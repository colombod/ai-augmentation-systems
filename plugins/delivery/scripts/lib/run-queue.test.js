// scripts/lib/run-queue.test.js — one whole test run at a time on a host: the oldest live ticket runs, a ticket whose
// process is gone (or whose number another process has now) is removed.
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const Q = require('./run-queue.js');

const stateEnv = () => ({ XDG_STATE_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'queue-')) });
const ticket = (env, at, t) => { const d = Q.dirOf(env); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `${at}-${t.pid}.json`), JSON.stringify({ at, what: 'x', ...t })); };
const tickets = (env) => fs.readdirSync(Q.dirOf(env)).filter((f) => f.endsWith('.json')).length;

test('a run waits for the oldest live one, says its place and who holds it, and runs once that is gone', () => {
  const env = stateEnv();
  const other = spawn('sleep', ['60'], { stdio: 'ignore' });
  try {
    ticket(env, 1000, { pid: other.pid, start: Q.startOf(other.pid), what: 'example of builder-2' });
    const said = [];
    let naps = 0;
    const mine = Q.take('example of builder-1', { env, say: (l) => said.push(l), sleep: () => { naps += 1; if (naps === 2) fs.rmSync(path.join(Q.dirOf(env), `1000-${other.pid}.json`)); } });
    assert.equal(naps, 2, 'it did not run while the other held the turn');
    assert.equal(said.length, 1, 'said once, not at every look');
    assert.match(said[0], new RegExp(`place 2.*example of builder-2.*${other.pid}`));
    assert.equal(tickets(env), 1);
    mine.release();
    assert.equal(tickets(env), 0);
  } finally { other.kill('SIGKILL'); }
});

test('a dead process and one that only has the number again hold nobody up', () => {
  const env = stateEnv();
  ticket(env, 1000, { pid: 2 ** 22 + 7, start: '1' });
  ticket(env, 1001, { pid: process.ppid, start: 'another start' });
  fs.writeFileSync(path.join(Q.dirOf(env), '1002-9.json'), 'torn');
  const mine = Q.take('me', { env, say: assert.fail, sleep: () => assert.fail('it waited') });
  assert.equal(tickets(env), 1);
  mine.release();
});

test('a later ticket never goes before an earlier one, also when the clock went back', () => {
  const env = stateEnv();
  const ahead = Date.now() + 3600e3;
  ticket(env, ahead, { pid: process.pid, start: Q.startOf(process.pid), what: 'first' });
  assert.throws(() => Q.take('second', { env, say() {}, sleep: () => { throw new Error('waits'); } }), /waits/);
});

test('a queue that cannot be kept ends the wait at once with its reason, a lock left in it or not', { skip: process.getuid && process.getuid() === 0 && 'an administrator writes everywhere' }, () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-')), 'f');
  fs.writeFileSync(file, '');
  assert.throws(() => Q.take('me', { env: { XDG_STATE_HOME: file }, say: assert.fail, sleep: () => assert.fail('it waited') }), /ENOTDIR|EEXIST/);
  for (const lock of [false, true]) {
    const env = stateEnv();
    fs.mkdirSync(Q.dirOf(env), { recursive: true });
    if (lock) fs.writeFileSync(path.join(Q.dirOf(env), '.lock'), '');
    fs.chmodSync(Q.dirOf(env), 0o555);
    try { assert.throws(() => Q.take('me', { env, say: assert.fail, sleep: () => assert.fail('it waited') }), /EACCES/); } finally { fs.chmodSync(Q.dirOf(env), 0o755); }
  }
});

test('a killed run whose tests still run holds the turn until they end or their time is up', () => {
  const env = stateEnv();
  const runner = path.join(Q.checksDir(env), 'r.runner');
  ticket(env, 1000, { pid: 2 ** 22 + 7, start: '1', what: 'killed', runner, limit: 60e3 });
  const tests = spawn('sleep', ['60'], { stdio: 'ignore' });
  try {
    fs.writeFileSync(runner, JSON.stringify({ pid: tests.pid, start: Q.startOf(tests.pid) }));
    let naps = 0;
    const said = [];
    Q.take('me', { env, say: (l) => said.push(l), sleep: () => { naps += 1; fs.writeFileSync(runner, JSON.stringify({ pid: tests.pid, start: 'over' })); } }).release();
    assert.equal(naps, 1);
    assert.match(said.join(), new RegExp(`killed \\(process ${tests.pid},`), 'the process that holds the turn');
    // tests that hang hold it no longer than the product gives them
    ticket(env, 1000, { pid: 2 ** 22 + 7, start: '1', what: 'killed', runner, limit: 60e3 });
    fs.writeFileSync(runner, JSON.stringify({ pid: tests.pid, start: Q.startOf(tests.pid) }));
    fs.utimesSync(runner, new Date(), new Date(Date.now() - 61e3));
    Q.take('me', { env, say: assert.fail, sleep: () => assert.fail('it waited') }).release();
  } finally { tests.kill('SIGKILL'); }
});

require('./testing/role-env.js').clearRoleEnv();
// scripts/bead-read.test.js -- a bd read that timed out or failed is reported as that, never as "no bead"
// (8l1.4.1.2.1): verify-run.js and review.js said "no bead <id>" for a bead bd show then found, because a
// read that only timed out under load was taken for a missing bead.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeBd } = require('./lib/bd.js');
const { makeProject, memBd, storyBead } = require('./testing/gate-fixture.js');
const { loadManifest } = require('./lib/manifest.js');
const vr = require('./verify-run.js');
const review = require('./review.js');

const BEAD = 'ex-vault-0n9-3';
const H1 = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

// A bd on PATH that answers every call with this shell body
function bdThat(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-read-'));
  fs.writeFileSync(path.join(dir, 'bd'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` };
}
const LOCKED = 'echo "warning: beads.role not configured" >&2; echo "Error: database is locked" >&2; exit 1';
const SLOW = 'sleep 5';
const NONE = `echo 'Error fetching ${BEAD}: no issue found matching "${BEAD}"' >&2; exit 1`;

function setup() {
  const root = makeProject();
  const team = { ...loadManifest(root).team, product_github: 'example/example' };
  const who = (instance) => ({ root, team, instance, roleId: instance.replace(/-\d+$/, ''), actor: `dev@pc/${instance}` });
  return { root, who };
}

const verify = (bd) => { const { root, who } = setup(); return vr.main(['run', BEAD, '--criterion', '1'], { cwd: root, env: {}, bd, now: '2026-11-14T10:00:00.000Z', who: who('reality-checker') }); };
const request = (bd) => {
  const { who } = setup();
  return review.main(['request', '478', '--reviewer', 'agent-1', '--head', H1, '--branch', 'team/builder-1', '--bead', BEAD, '--lines', '120'], { bd, gh: () => ({ unavailable: 'gh is not installed' }), who: who('delivery-lead') });
};

test('verify-run.js names a bd error, and a bd that timed out, instead of "no bead"', () => {
  const locked = verify(makeBd({ env: bdThat(LOCKED) }));
  assert.equal(locked.code, 1);
  assert.match(locked.out, /bead ex-vault-0n9-3 could not be read: Error: database is locked; try again in a moment/);
  assert.doesNotMatch(locked.out, /no bead/);
  const slow = verify(makeBd({ env: bdThat(SLOW), timeoutMs: 300 }));
  assert.match(slow.out, /could not be read: bd did not answer within 300 ms \(timed out\)/);
  assert.doesNotMatch(slow.out, /no bead/);
  // a bead bd really does not have is still "no bead"
  assert.match(verify(makeBd({ env: bdThat(NONE) })).out, /verify-run\.js: no bead ex-vault-0n9-3$/);
});

test('review.js request names a bd error, and a bd that timed out, instead of "no bead"', () => {
  const locked = request(makeBd({ env: bdThat(LOCKED) }));
  assert.equal(locked.code, 1);
  assert.match(locked.out, /bead ex-vault-0n9-3 could not be read: Error: database is locked/);
  assert.doesNotMatch(locked.out, /no bead/);
  const slow = request(makeBd({ env: bdThat(SLOW), timeoutMs: 300 }));
  assert.match(slow.out, /could not be read: bd did not answer within 300 ms \(timed out\)/);
  assert.match(request(makeBd({ env: bdThat(NONE) })).out, /no bead ex-vault-0n9-3/);
  // the success direction: the same request with a store that has the bead goes through
  const ok = request(memBd([storyBead({ metadata: { authors: [{ actor: 'dev@pc/builder-1', role: 'builder' }] } })]));
  assert.equal(ok.code, 0, ok.out);
});

test('a test store whose show() throws is reported as unreadable, not missing', () => {
  const store = { show() { throw new Error('bd show x --json: Error: connection refused'); } };
  const out = verify(store).out;
  assert.match(out, /could not be read: Error: connection refused/);
  assert.doesNotMatch(out, /no bead/);
});

// 8l1.4.1.2.1.2: the other scripts that refuse on a failed read, and evidence add once its row is on disk
const lockedStore = () => ({ show() { throw new Error(`bd show ${BEAD} --json: Error: database is locked`); } });
const NAMED = /bead ex-vault-0n9-3 could not be read: Error: database is locked; try again in a moment/;

test('ready.js, reality-check.js plan and run-record name a failed read, and a missing bead stays "no bead"', async () => {
  const ready = require('./ready.js');
  const rc = require('./reality-check.js');
  const { root, who } = setup();
  const calls = [
    (bd) => ready.main([BEAD], { cwd: root, env: {}, bd, who: who('delivery-lead') }),
    (bd) => rc.main(['plan', BEAD], { cwd: root, env: {}, bd, who: who('delivery-lead') }),
    (bd) => rc.main(['run-record', BEAD, '--criterion', '1', '--result', 'pass', '--artifact', 'x.txt', '--observed-version', 'v1'], { cwd: root, env: {}, bd, who: who('reality-checker') }),
  ];
  for (const run of calls) {
    const locked = await run(lockedStore());
    assert.equal(locked.code, 1, locked.out);
    assert.match(locked.out, NAMED);
    assert.doesNotMatch(locked.out, /no bead/);
    assert.match((await run(memBd([]))).out, /no bead ex-vault-0n9-3/);
  }
});

test('a3.js close names a fix bead it could not read, and a missing one stays "no bead"', () => {
  const a3 = require('./a3.js');
  const A = require('./lib/andon.js');
  const { root, who } = setup();
  const dm = who('delivery-lead');
  const opts = (bd) => ({ cwd: root, env: {}, bd, who: dm, now: '2026-11-14T10:00:00.000Z' });
  const words = 'the check ran against an earlier build than the one deployed, so its pass said nothing about the change';
  const opened = a3.main(['new', '--trigger', 'ci:main', '--title', 'a stale check', ...require('./lib/andon.js').SECTIONS.flatMap(([k]) => [`--${k}`, words])], opts(memBd([])));
  assert.equal(opened.code, 0, opened.out);
  const close = (bd) => a3.main(['close', opened.a3, '--fix', BEAD, '--proof', 'ci run 12'], opts(bd));
  const locked = close(lockedStore());
  assert.equal(locked.code, 1, locked.out);
  assert.match(locked.out, NAMED);
  assert.doesNotMatch(locked.out, /no bead/);
  assert.match(close(memBd([])).out, /no bead ex-vault-0n9-3/);
});

test('evidence add keeps its row and warns when bd fails after the row is on disk', () => {
  const evidence = require('./evidence.js');
  const G = require('./lib/gates.js');
  const { root, who } = setup();
  const sha = 'd478aa11';
  const good = memBd([storyBead({ metadata: { deployed_sha: sha, deployed_at: '2026-11-14T09:00:00.000Z' } })]);
  const add = (bd) => evidence.main(['add', BEAD, '--criterion', '1', '--result', 'pass', '--surface', 'S1', '--sha', sha, '--record', 'dec-chief-of-staff-1'],
    { cwd: root, env: {}, bd, now: '2026-11-14T10:00:00.000Z', who: who('delivery-lead'), verifyRecord: require('./testing/gate-fixture.js').ownerVerify('dec-chief-of-staff-1') });
  assert.equal(add(good).code, 0);
  // both criteria pass, so the next step would set the verified label, and that write fails
  const second = (bd) => evidence.main(['add', BEAD, '--criterion', '2', '--result', 'pass', '--surface', 'S1', '--sha', sha, '--record', 'dec-chief-of-staff-1'],
    { cwd: root, env: {}, bd, now: '2026-11-14T10:00:00.000Z', who: who('delivery-lead'), verifyRecord: require('./testing/gate-fixture.js').ownerVerify('dec-chief-of-staff-1') });
  const failing = { ...good, update: (id, change) => { if ((change.addLabels || []).length) throw new Error(`bd update ${id}: Error: database is locked`); good.update(id, change); } };
  const before = G.readEvidence(root, BEAD).length;
  const r = second(failing);
  assert.equal(r.code, 0, r.out);
  assert.equal(G.readEvidence(root, BEAD).length, before + 1);
  assert.match(r.out, /ev-ex-vault-0n9-3-2: criterion 2 pass/);
  assert.match(r.out, /the verified label of ex-vault-0n9-3 was not updated \(Error: database is locked\)/);
  assert.doesNotMatch(r.out, /all criteria verified/);
  // and with bd answering, the same step reports the verification
  assert.match(second(good).out, /all criteria verified: state-verified/);
  // the write before that one, of the row's head on the bead, can fail the same way
  const rows = G.readEvidence(root, BEAD).length;
  const noHead = second({ ...good, update: (id, change) => { if (JSON.stringify((change.metadata || {}).evidence_head) !== JSON.stringify(good.show(id).metadata.evidence_head) && change.metadata) throw new Error(`bd update ${id}: Error: database is locked`); good.update(id, change); } });
  assert.equal(noHead.code, 0, noHead.out);
  assert.equal(G.readEvidence(root, BEAD).length, rows + 1);
  assert.match(noHead.out, /is written, but bd did not take the write \(Error: database is locked\), so its evidence_head is not recorded/);
  // adding again once bd answers records the head
  const again = second(good);
  assert.equal(again.code, 0, again.out);
  assert.doesNotMatch(again.out, /not recorded/);
  assert.equal(G.headProblem(G.readEvidenceChecked(root, BEAD), good.show(BEAD)), null);
  // every write failing from the start: the row is kept all the same, unannounced, and is refused until a later write
  good.update(BEAD, { removeLabels: [G.STATE.verified] });
  const count = G.readEvidence(root, BEAD).length;
  const none = second({ ...good, update: (id) => { throw new Error(`bd update ${id}: Error: database is locked`); } });
  assert.equal(none.code, 0, none.out);
  assert.equal(G.readEvidence(root, BEAD).length, count + 1);
  assert.match(none.out, /its evidence_head is not recorded/);
  assert.match(G.headProblem(G.readEvidenceChecked(root, BEAD), good.show(BEAD)), /not the recorded row/);
  assert.equal(second(good).code, 0);
  assert.equal(G.headProblem(G.readEvidenceChecked(root, BEAD), good.show(BEAD)), null);
  // the read after the row fails: the bead answers until a row has been added, then no more
  const held = G.readEvidence(root, BEAD).length;
  const blind = second({ ...good, show: (id) => { if (G.readEvidence(root, BEAD).length > held) throw new Error(`bd show ${id} --json: Error: database is locked`); return good.show(id); } });
  assert.equal(blind.code, 0, blind.out);
  assert.equal(G.readEvidence(root, BEAD).length, held + 1);
  assert.match(blind.out, /is written, but bead ex-vault-0n9-3 could not be read: .*so its evidence_head is not recorded/);
  // a row kept as a side arm, on another sha than the deployed one, says so too
  const side = evidence.main(['add', BEAD, '--criterion', '2', '--result', 'pass', '--surface', 'S1', '--sha', 'ffffffff', '--record', 'dec-chief-of-staff-1'],
    { cwd: root, env: {}, bd: { ...good, update: (id, change) => { if (change.metadata && JSON.stringify(change.metadata.evidence_head) !== JSON.stringify(good.show(id).metadata.evidence_head)) throw new Error(`bd update ${id}: Error: database is locked`); good.update(id, change); } }, now: '2026-11-14T10:00:00.000Z', who: who('delivery-lead'), verifyRecord: require('./testing/gate-fixture.js').ownerVerify('dec-chief-of-staff-1') });
  assert.notEqual(side.code, 0, side.out);
  assert.match(side.out, /Kept as side arm ev-ex-vault-0n9-3-\d+\.\nwarning: ev-ex-vault-0n9-3-\d+ is written, but bd did not take the write \(Error: database is locked\), so its evidence_head is not recorded/);
});

// 8l1.4.1.2.1.1: the bead is told of a row before it is appended, so a head write that fails after it refuses nothing
function ledgerFixture() {
  const evidence = require('./evidence.js');
  const G = require('./lib/gates.js');
  const { root, who } = setup();
  const sha = 'd478aa11';
  const good = memBd([storyBead({ metadata: { deployed_sha: sha, deployed_at: '2026-11-14T09:00:00.000Z' } })]);
  const owner = require('./testing/gate-fixture.js').ownerVerify('dec-chief-of-staff-1');
  const run = (bd, args) => evidence.main(args, { cwd: root, env: {}, bd, now: '2026-11-14T10:00:00.000Z', who: who('delivery-lead'), verifyRecord: owner });
  const add = (criterion, bd = good, result = 'pass') => run(bd, ['add', BEAD, '--criterion', criterion, '--result', result, '--surface', 'S1', '--sha', sha, '--record', 'dec-chief-of-staff-1']);
  const deploy = () => run(good, ['state', BEAD, 'deployed', '--sha', sha]);
  // a store that refuses the writes of one field, so many times
  const failing = (key, times = Infinity) => {
    const held = () => JSON.stringify(good.show(BEAD).metadata[key] || null);
    return { ...good, update: (id, change) => {
      if (change.metadata && change.metadata[key] && JSON.stringify(change.metadata[key]) !== held() && times-- > 0) throw new Error(`bd update ${id}: Error: database is locked`);
      good.update(id, change);
    } };
  };
  const problem = () => G.headProblem(G.readEvidenceChecked(root, BEAD), good.show(BEAD));
  const meta = () => good.show(BEAD).metadata;
  const file = G.evidenceFile(root, BEAD);
  const lines = () => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const sha12 = (l) => require('crypto').createHash('sha256').update(l).digest('hex').slice(0, 12);
  const byHand = () => fs.appendFileSync(file, `${JSON.stringify({ id: `ev-${BEAD}-${lines().length + 1}`, seq: lines().length + 1, prev: sha12(lines().at(-1)) })}\n`);
  return { G, root, good, add, deploy, failing, problem, meta, file, lines, byHand };
}

test('evidence add: a fail result is kept where the bead cannot be told of the row first', () => {
  const { G, root, add, failing, problem, meta } = ledgerFixture();
  const r = add('1', failing('evidence_pending'), 'fail');
  assert.equal(r.code, 0, r.out);
  assert.equal(G.readEvidence(root, BEAD)[0].result, 'fail');
  assert.equal(meta().evidence_head.seq, 1);
  assert.equal(problem(), null);
});

test('an andon on a row whose head write failed stops all the same', () => {
  const { root, add, failing, good } = ledgerFixture();
  const { triggerState } = require('./lib/goal.js');
  add('1');
  add('2', failing('evidence_head'), 'fail');
  assert.equal(triggerState(root, `andon:ev-${BEAD}-2`, { bead: good.show(BEAD) }).open, true);
  // the first row of a bead, with no head recorded at all
  const first = ledgerFixture();
  first.add('1', first.failing('evidence_head'), 'fail');
  assert.equal(triggerState(first.root, `andon:ev-${BEAD}-1`, { bead: first.good.show(BEAD) }).open, true);
});

test('an andon on an announced row stays, whatever is written after it while its head is behind', () => {
  const { root, good, add, failing, byHand, file, meta } = ledgerFixture();
  const { triggerState } = require('./lib/goal.js');
  add('1');
  add('2', failing('evidence_head'), 'fail');
  const open = (bead = good.show(BEAD)) => triggerState(root, `andon:ev-${BEAD}-2`, { bead }).open;
  const whole = fs.readFileSync(file, 'utf8');
  byHand();
  assert.equal(open(), true);
  fs.writeFileSync(file, `${whole}junk\n`);
  assert.equal(open(), true);
  fs.writeFileSync(file, whole);
  add('1', failing('evidence_head'));
  assert.equal(meta().evidence_head.seq, 1);
  assert.equal(open(), true);
  // announced further on, and that row never written
  assert.equal(open({ metadata: { ...meta(), evidence_pending: { seq: 9, hash: 'x' } } }), true);
});

test('an announced row is read as what it is: a pass is no andon, although its head is behind', () => {
  const { triggerState } = require('./lib/goal.js');
  // the first row of a bead, with no head recorded
  const first = ledgerFixture();
  first.add('1', first.failing('evidence_head'));
  assert.match(triggerState(first.root, `andon:ev-${BEAD}-1`, { bead: first.good.show(BEAD) }).why, /not a failed check row/);
  // a recorded head, the announced row, and a row after it
  const { root, good, add, failing, byHand } = ledgerFixture();
  add('1');
  add('2', failing('evidence_head'));
  byHand();
  assert.match(triggerState(root, `andon:ev-${BEAD}-2`, { bead: good.show(BEAD) }).why, /not a failed check row/);
});

test('an announced row that never lands leaves a head already behind accepted', () => {
  const { G, add, failing, problem, meta, file, lines } = ledgerFixture();
  add('1');
  add('2', failing('evidence_head'));
  // the next row is announced and the process stops before it is written
  const append = fs.appendFileSync;
  fs.appendFileSync = (f, ...rest) => { if (f === file) throw new Error('killed'); return append(f, ...rest); };
  try { assert.throws(() => add('1'), /killed/); } finally { fs.appendFileSync = append; }
  assert.equal(lines().length, 2);
  assert.equal(meta().evidence_head.seq, 2);
  assert.equal(problem(), null);
  assert.equal(G.readEvidence(require('path').resolve(file, '../../..'), BEAD).length, 2);
});

test('an announcement still standing in for the head is not replaced where that head cannot be recorded', () => {
  const { add, failing, problem, meta, file, lines } = ledgerFixture();
  add('1');
  add('2', failing('evidence_head'));
  const append = fs.appendFileSync;
  fs.appendFileSync = (f, ...rest) => { if (f === file) throw new Error('killed'); return append(f, ...rest); };
  try { assert.throws(() => add('1', failing('evidence_head')), /killed/); } finally { fs.appendFileSync = append; }
  assert.equal(lines().length, 2);
  assert.equal(meta().evidence_pending.seq, 2);
  assert.equal(problem(), null);
});

test('the ledger lock is kept while its holder runs, and broken once the holder is gone', () => {
  const { G, root, add, file } = ledgerFixture();
  add('1');
  const lock = `${file}.lock`;
  const old = () => fs.utimesSync(lock, new Date(Date.now() - 600000), new Date(Date.now() - 600000));
  const held = (pid, host = require('os').hostname()) => fs.writeFileSync(lock, `${host}\n${pid}`);
  held(process.pid);
  old();
  const { withLock } = require('./lib/lock.js');
  assert.throws(() => withLock(lock, () => 1, { strict: true, waitMs: 20, staleMs: 30 * 60000, owner: true }), (err) => err.code === 'LOCK_HELD');
  const dead = require('child_process').spawnSync(process.execPath, ['-e', '0']).pid;
  // the same process number on another host says nothing here
  held(dead, 'another-host');
  assert.throws(() => withLock(lock, () => 1, { strict: true, waitMs: 20, staleMs: 30 * 60000, owner: true }), (err) => err.code === 'LOCK_HELD');
  held(dead);
  assert.equal(G.ledgerLock(root, BEAD, () => fs.readFileSync(lock, 'utf8')), `${require('os').hostname()}\n${process.pid}`);
});

test('evidence add: a failed head write is retried, and a head left behind is not refused and is recorded by the next command', () => {
  const { add, deploy, failing, problem, meta } = ledgerFixture();
  assert.doesNotMatch(add('1', failing('evidence_head', 2)).out, /not recorded/);
  assert.equal(meta().evidence_head.seq, 1);
  const lost = add('2', failing('evidence_head'));
  assert.equal(lost.code, 0, lost.out);
  assert.match(lost.out, /its evidence_head is not recorded/);
  assert.equal(meta().evidence_head.seq, 1);
  assert.equal(problem(), null);
  deploy();
  assert.equal(meta().evidence_head.seq, 2);
  assert.equal(problem(), null);
});

test('a head behind is accepted only for the announced row, with the recorded row in place, and nothing else is recorded', () => {
  const { G, good, add, deploy, failing, problem, meta, file, lines, byHand } = ledgerFixture();
  add('1');
  add('2', failing('evidence_head'));
  const whole = fs.readFileSync(file, 'utf8');
  // a hand-written row after the announced one: refused, and no command records it
  byHand();
  assert.match(problem(), /the file ends at row 3, not the recorded row 1/);
  deploy();
  assert.equal(meta().evidence_head.seq, 1);
  // a hand-written row where the announced one was
  fs.writeFileSync(file, `${lines()[0]}\n`);
  byHand();
  assert.match(problem(), /the file ends at row 2, not the recorded row 1/);
  // the announced row is there, and the recorded one is not the bead's
  fs.writeFileSync(file, whole);
  const bead = (head, pending = meta().evidence_pending) => ({ metadata: { evidence_head: head, evidence_pending: pending } });
  const read = () => G.readEvidenceChecked(good.root || require('path').resolve(file, '../../..'), BEAD);
  assert.match(G.headProblem(read(), bead({ seq: 1, hash: 'other' })), /the file ends at row 2/);
  // rows cut off: the recorded head is ahead of an announced one
  fs.writeFileSync(file, `${lines()[0]}\n`);
  assert.match(G.headProblem(read(), bead({ seq: 2, hash: 'x' }, { seq: 1, hash: read().head.hash })), /the file ends at row 1, not the recorded row 2/);
});

test('the head is written under the ledger lock, so a later one is not overwritten by an earlier', () => {
  const { good, add, file } = ledgerFixture();
  const held = [];
  add('1', { ...good, update: (id, change) => { if (change.metadata) held.push(fs.existsSync(`${file}.lock`)); good.update(id, change); } });
  assert.deepEqual(held.slice(0, 2), [true, true]);
});

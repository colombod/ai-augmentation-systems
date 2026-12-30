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
  const noHead = second({ ...good, update: (id, change) => { if ((change.metadata || {}).evidence_head) throw new Error(`bd update ${id}: Error: database is locked`); good.update(id, change); } });
  assert.equal(noHead.code, 0, noHead.out);
  assert.equal(G.readEvidence(root, BEAD).length, rows + 1);
  assert.match(noHead.out, /is written, but bd did not take the write \(Error: database is locked\), so its evidence_head is not recorded/);
  // adding again once bd answers records the head
  const again = second(good);
  assert.equal(again.code, 0, again.out);
  assert.doesNotMatch(again.out, /not recorded/);
  assert.equal(G.headProblem(G.readEvidenceChecked(root, BEAD), good.show(BEAD)), null);
  // every write failing: the head's and then the label's, on a bead that is not yet labelled
  good.update(BEAD, { removeLabels: [G.STATE.verified] });
  const count = G.readEvidence(root, BEAD).length;
  const none = second({ ...good, update: (id) => { throw new Error(`bd update ${id}: Error: database is locked`); } });
  assert.equal(none.code, 0, none.out);
  assert.equal(G.readEvidence(root, BEAD).length, count + 1);
  assert.match(none.out, /its evidence_head is not recorded/);
  assert.match(none.out, /the verified label of ex-vault-0n9-3 was not updated/);
  // the read after the row fails: the bead answers until a row has been added, then no more
  const held = G.readEvidence(root, BEAD).length;
  const blind = second({ ...good, show: (id) => { if (G.readEvidence(root, BEAD).length > held) throw new Error(`bd show ${id} --json: Error: database is locked`); return good.show(id); } });
  assert.equal(blind.code, 0, blind.out);
  assert.equal(G.readEvidence(root, BEAD).length, held + 1);
  assert.match(blind.out, /is written, but bead ex-vault-0n9-3 could not be read: .*so its evidence_head is not recorded/);
  // a row kept as a side arm, on another sha than the deployed one, says so too
  const side = evidence.main(['add', BEAD, '--criterion', '2', '--result', 'pass', '--surface', 'S1', '--sha', 'ffffffff', '--record', 'dec-chief-of-staff-1'],
    { cwd: root, env: {}, bd: { ...good, update: (id) => { throw new Error(`bd update ${id}: Error: database is locked`); } }, now: '2026-11-14T10:00:00.000Z', who: who('delivery-lead'), verifyRecord: require('./testing/gate-fixture.js').ownerVerify('dec-chief-of-staff-1') });
  assert.notEqual(side.code, 0, side.out);
  assert.match(side.out, /Kept as side arm ev-ex-vault-0n9-3-\d+\.\nwarning: ev-ex-vault-0n9-3-\d+ is written, but bd did not take the write \(Error: database is locked\), so its evidence_head is not recorded/);
});

// 8l1.4.1.2.1.1: the row is on disk and the write of its head fails
test('a failed evidence_head write is retried, and a head left behind is read as written and recorded by the next command', () => {
  const evidence = require('./evidence.js');
  const G = require('./lib/gates.js');
  const fs = require('fs');
  const { root, who } = setup();
  const sha = 'd478aa11';
  const good = memBd([storyBead({ metadata: { deployed_sha: sha, deployed_at: '2026-11-14T09:00:00.000Z' } })]);
  const add = (criterion, bd) => evidence.main(['add', BEAD, '--criterion', criterion, '--result', 'pass', '--surface', 'S1', '--sha', sha, '--record', 'dec-chief-of-staff-1'],
    { cwd: root, env: {}, bd, now: '2026-11-14T10:00:00.000Z', who: who('delivery-lead'), verifyRecord: require('./testing/gate-fixture.js').ownerVerify('dec-chief-of-staff-1') });
  const failing = (times) => ({ ...good, update: (id, change) => { if ((change.metadata || {}).evidence_head && times-- > 0) throw new Error(`bd update ${id}: Error: database is locked`); good.update(id, change); } });
  const problem = () => G.headProblem(G.readEvidenceChecked(root, BEAD), good.show(BEAD));
  const recorded = () => (good.show(BEAD).metadata.evidence_head || {}).seq;

  // twice locked, then taken
  const retried = add('1', failing(2));
  assert.doesNotMatch(retried.out, /not recorded/);
  assert.equal(recorded(), 1);

  // never taken: the head stays at row 1, the file ends at row 2, and nothing refuses it
  const lost = add('2', failing(Infinity));
  assert.equal(lost.code, 0, lost.out);
  assert.match(lost.out, /its evidence_head is not recorded/);
  assert.equal(recorded(), 1);
  assert.equal(problem(), null);

  // a line added by hand after it is still refused, chained or not
  const file = G.evidenceFile(root, BEAD);
  const text = fs.readFileSync(file, 'utf8');
  const last = text.trim().split('\n').pop();
  const prev = require('crypto').createHash('sha256').update(last).digest('hex').slice(0, 12);
  fs.appendFileSync(file, `${JSON.stringify({ id: `ev-${BEAD}-3`, seq: 3, prev })}\n`);
  assert.match(problem(), /the file ends at row 3, not the recorded row 1/);
  fs.writeFileSync(file, text);

  // the next command that writes records the head, with no row added
  evidence.main(['state', BEAD, 'deployed', '--sha', sha], { cwd: root, env: {}, bd: good, who: who('delivery-lead') });
  assert.equal(recorded(), 2);
  assert.equal(problem(), null);
});

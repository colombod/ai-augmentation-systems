// scripts/state-record.test.js — a state label counts only with the record behind it (lib/gates.js stateOf), read
// through lib/bd.js as every tool reads it: bd copies a parent's labels onto a new child, and a label can be set by hand.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const G = require('./lib/gates.js');
const W = require('./lib/waves.js');
const evidence = require('./evidence.js');
const R = require('./lib/reviews.js');
const { makeBd } = require('./lib/bd.js');
const { makeProject, memBd, storyBead } = require('./testing/gate-fixture.js');

const FAKE = path.join(__dirname, 'testing');
const SHA = 'b91055f885f0c292acbfa335c645327217fa5df5';
const OLD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const ALL = ['story', 'state-merged', 'state-deployed', 'state-verified'];
const STORY = `---\nid: flag-01\ntitle: Fail a praised dry run\n---\n\n## Acceptance criteria\n\n${[1, 2, 3, 4].map((n) => `${n}. A maintainer sees result ${n}.\n   - Probe: the command prints it; where: S1; by: reality-check`).join('\n')}\n`;

// a project folder with the story and its evidence, and the bead in a tracker bd reads: the shape of a story a team
// closed properly (merged from a pull request, deployed, five rows, the fourth criterion run twice)
function closedStory({ rows = [[1, 'pass'], [2, 'pass'], [3, 'pass'], [4, 'pass'], [4, 'pass']], sha = SHA, labels = ALL, metadata = {}, actor = 'dev@pc/reality-checker' } = {}) {
  const root = makeProject({ story: STORY, file: 'flag-01.md', checkScript: false });
  let head;
  for (const [criterion, result] of rows) head = G.appendEvidence(root, 'ex-flag-01', { type: 'row', criterion, result, surface: 'S1', sha, by: 'reality-checker', actor, at: '2026-12-23T03:47:00Z', arm: 'main', via: 'reality-check' }).head;
  const bead = { id: 'ex-flag-01', title: 'Fail a praised dry run', status: 'closed', type: 'task', assignee: 'dev@pc/builder-1', labels,
    metadata: { area: 'flag', wave: 1, story: 'flag-01', story_file: 'flag-01.md', merged_pr: '320', merged_at: '2026-12-23T03:46:19Z', deployed_sha: SHA, deployed_at: '2026-12-23T03:46:43Z', ...(head ? { evidence_head: head } : {}), ...metadata } };
  const store = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'state-')), 'store.json');
  fs.writeFileSync(store, JSON.stringify({ issues: { [bead.id]: bead }, deps: [] }));
  const env = { ...process.env, PATH: `${FAKE}${path.delimiter}${process.env.PATH}`, BD_FAKE_STORE: store };
  return { root, bd: makeBd({ cwd: root, env }), id: bead.id };
}
const read = (o) => { const t = closedStory(o); return t.bd.show(t.id); };

test('a bare label is no state: it reads as what it is, on an open bead and a closed one', () => {
  for (const s of ['merged', 'deployed', 'verified']) {
    for (const status of ['open', 'closed']) {
      const b = { id: 'x', status, labels: ['story', `state-${s}`], metadata: {} };
      assert.equal(G.stateOf(b), null, s);
      assert.equal(G.stateText(b), `labelled ${s}, no record`);
    }
  }
  assert.equal(G.stateOf({ labels: ['state-deployed'] }), null);
  assert.equal(G.stateText({ labels: ['story'] }), null);
});

test('each state counts with its own record, and what a label claims beyond it is said', () => {
  const b = (labels, metadata) => ({ id: 'x', labels: labels.map((s) => `state-${s}`), metadata });
  assert.equal(G.stateOf(b(['merged'], { merged_pr: '4', merged_sha: OLD })), 'merged');
  assert.equal(G.stateOf(b(['merged'], { merged_pr: '4', merged_at: '2026-10-01T00:00:00Z' })), 'merged', 'recorded before the commit was kept on the bead');
  assert.equal(G.stateOf(b(['merged'], { merged_pr: '4' })), null, 'a pull request number alone');
  assert.equal(G.stateOf(b(['merged'], { merged_sha: OLD })), null, 'a commit alone');
  assert.equal(G.stateOf(b(['merged', 'deployed'], { deployed_sha: SHA })), 'deployed');
  const half = b(['merged', 'deployed'], { merged_pr: '4', merged_sha: OLD });
  assert.equal(G.stateOf(half), 'merged');
  assert.equal(G.stateText(half), 'merged, labelled deployed, no record');
  // a record without the label claims nothing: the label is still what marks it
  assert.equal(G.stateOf(b([], { deployed_sha: SHA })), null);
});

test('a story closed properly still reads as verified, by every way bd is read', () => {
  const t = closedStory();
  for (const b of [t.bd.show(t.id), t.bd.lookup(t.id).bead, t.bd.list({ label: 'story', all: true })[0]]) {
    assert.equal(G.stateOf(b), 'verified');
    assert.equal(G.stateText(b), 'verified');
  }
  assert.equal(W.areas([t.bd.show(t.id)]).get('flag').current, null, 'its wave is finished');
});

test('verified needs a counting pass row per criterion at the deployed commit: a label alone does not count', () => {
  const at = (o) => G.stateText(read(o));
  const bare = 'deployed, labelled verified, no record';
  assert.equal(at({ rows: [] }), bare, 'no row');
  assert.equal(at({ rows: [[1, 'pass'], [2, 'pass'], [3, 'pass']] }), bare, 'a criterion with none');
  assert.equal(at({ rows: [[1, 'pass'], [2, 'pass'], [3, 'pass'], [4, 'pass'], [4, 'fail']] }), bare, 'the last run failed');
  assert.equal(at({ sha: OLD }), bare, 'rows at another commit');
  assert.equal(at({ actor: 'dev@pc/builder-1' }), bare, 'rows by the builder');
  assert.equal(at({ metadata: { evidence_head: { seq: 5, hash: 'edited' } } }), bare, 'a file evidence.js did not leave so');
  assert.equal(at({ metadata: { deployed_sha: undefined } }), 'merged, labelled verified, no record');
  const w = W.areas([read({ rows: [] })]).get('flag');
  assert.equal(w.current, 1, 'its wave stays open');
  assert.equal(w.verified, 0);
});

test('a bead cannot say of itself that it is proven', () => {
  const t = closedStory({ rows: [], metadata: { proven: true } });
  assert.equal(G.stateOf(t.bd.show(t.id)), 'deployed');
});

test('evidence.js state merged records the pull request and its commit, and refuses without either', () => {
  const root = makeProject();
  const id = 'ex-vault-0n9-3';
  const who = { root, team: null, roleId: 'delivery-lead', instance: 'delivery-lead', actor: 'dev@pc/delivery-lead', roleDir: null };
  const bd = memBd([storyBead()]);
  const run = (...argv) => evidence.main(['state', id, 'merged', ...argv], { bd, who, now: '2026-12-23T04:00:00Z' });
  assert.equal(run().code, 2);
  const none = run('--pr', '320');
  assert.equal(none.code, 1);
  assert.match(none.out, /no merge of pull request 320 is recorded.*merge-gate\.js merged 320.*--sha/);
  assert.equal(G.stateOf(bd.show(id)), null);
  assert.ok(!bd.show(id).labels.includes('state-merged'), 'nothing was marked');
  R.append(root, '320', { type: 'merged', head: OLD, merge_commit: SHA, beads: [id], at: '2026-12-23T03:46:19Z' }, 'delivery-lead');
  assert.equal(run('--pr', '320').code, 0);
  assert.equal(bd.show(id).metadata.merged_sha, SHA);
  assert.equal(G.stateOf(bd.show(id)), 'merged');
  assert.equal(run('--pr', '321', '--sha', OLD).code, 0, 'a commit named by hand, where no merge is recorded');
  assert.equal(bd.show(id).metadata.merged_sha, OLD);
});

test('team status and the wave list say which labels have no record, and count only what has one', () => {
  const bare = { id: 'ex-child', title: 'x', status: 'open', labels: ['story', 'state-deployed'], metadata: { area: 'flag', wave: 1 } };
  const good = read();
  const s = G.stateCounts([bare, good]);
  assert.deepEqual([s.merged, s.deployed, s.verified], [0, 0, 1]);
  const { renderStatus } = require('./team-status.js');
  const out = renderStatus({ rows: [], drift: { missing: [], extra: [], wrong_model: [], stale: [] }, gates: { warnings: { byKind: {}, overdue: [], open: 0, acked: 0 }, states: s, notes: [] } });
  assert.match(out, /^Stories: merged 0, deployed 0, verified 1 /m);
  assert.match(out, /^Not proven: 1 story carries a state label with no record behind it.*: ex-child labelled deployed, no record$/m);
  const root = makeProject();
  const shown = require('./wave.js').main(['show'], { who: { root }, bd: memBd([bare]) });
  assert.match(shown.out, /ex-child labelled deployed, no record/);
});

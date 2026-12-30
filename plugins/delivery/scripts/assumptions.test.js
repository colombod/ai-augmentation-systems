// scripts/assumptions.test.js — the assumption register, D4 and the spike gate (R-14, R-15, R-16, R-18),
// replayed on Vault moments: the #478 intake built on the documentation's reading of the ChatGPT file
// hand-off, the R1 probe (10-12 14:09) that showed a local path, the cancelled probe, and #478's twin
// that was not a recording; and the PR 55 review's attacks on them. Real code paths: materialise's
// planner, assumptions.js, ready.js and bd-guard.js gateChecks. No session runs gateChecks: `t.claim` and `t.dm` show what
// that function answers about a claim, a close or a delete, not that a session is refused (lib/claim-gate.test.js has those).
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const A = require('./lib/assumptions.js');
const W = require('./lib/warnings.js');
const { planGraph } = require('./lib/plan-graph.js');
const { parseSpikes } = require('./lib/plan-docs.js');
const { loadManifest } = require('./lib/manifest.js');
const { reasonProblems } = require('./lib/short-reason.js');
const { main: assumptions } = require('./assumptions.js');
const { main: ready } = require('./ready.js');
const { gateChecks } = require('../hooks/scripts/bd-guard.js');
const { STORY, makeProject, planCheck, storyBead, memBd } = require('./testing/gate-fixture.js');

const FILE_HANDOFF = 'The ChatGPT app passes an attached file to the tool as an https download link';
const PASTE = 'A player can paste 5,000 lines of CSV in one message';
const row = (id, statement, kind, criteria, status = 'assumed', evidence = '', owner = 'PM') => `| ${id} | ${statement} | ${kind} | ${criteria} | ${status} | ${evidence} | ${owner} |`;
const register = (...rows) => `# Assumptions: vault\n\n## Register\n\n${A.HEADER}\n| :-- | :-- | :-- | :-- | :-- | :-- | :-- |\n${rows.join('\n')}\n`;
const ARCH = `# Architecture\n\n## Spikes\n\n| # | Question to answer | Decision it informs | Decision rule | Decision owner | Time box | Blocks | Assumption |\n| :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| 1 | What does the tool receive when a player attaches a CSV in ChatGPT plain chat? | how the intake reads the file | an https link: build the download intake; a local path or nothing: change the design to paste-in; no answer in the box: stop | PM | 1 hour | | A-8 |
| 2 | Does a 5,000-line paste arrive whole? | the paste-in intake | whole: build it; cut: split the paste | DM | 1 hour | | A-10 |\n`;
const OTHER = STORY.replace('id: vault-0n9-3', 'id: vault-0n9-4').replace('Import a collection by dropping a CSV in the chat', 'Show the collection summary');
// owner records: -30 is scoped to the file hand-off spike, -31 to nothing
const scoped = (beads) => ({ ok: true, chain: [{ kind: 'decision', scope: { beads, labels: [] } }, { kind: 'input', source: 'human', text: '' }] });
const VERIFY = (root, id) => (id === 'dec-chief-of-staff-30' ? scoped(['ex-vault-spike-a-8']) : id === 'dec-chief-of-staff-31' ? scoped([]) : { ok: false, error: 'not found' });

// the project, its register, the planner's beads for it, and one role session per actor
function setup(rows, { arch = ARCH } = {}) {
  const root = makeProject();
  fs.writeFileSync(path.join(root, '.delivery', 'stories', 'vault-0n9-4.md'), OTHER);
  planCheck(root, storyBead({ id: 'ex-vault-0n9-4', metadata: { story_file: 'vault-0n9-4.md' } }));
  fs.writeFileSync(A.fileOf(root, 'vault'), register(...rows));
  const team = loadManifest(root).team;
  const plan = planGraph({ prefix: 'ex', initiative: 'vault', sha: 'abc1234', roadmap: { phases: [{ number: '1', name: 'Collections', items: [] }] },
    stories: [{ id: 'vault-0n9-3', title: 'Import', phase: '1', dependsOn: [], file: 'vault-0n9-3.md' }, { id: 'vault-0n9-4', title: 'Summary', phase: '1', dependsOn: [], file: 'vault-0n9-4.md' }],
    spikes: parseSpikes(arch), assumptions: A.loadRegister(root, 'vault').rows });
  const spikes = plan.beads.filter((b) => b.labels.includes('spike')).map((b) => ({ ...b, status: 'open' }));
  const bd = memBd([storyBead({ status: 'open', assignee: null, metadata: { story: 'vault-0n9-3' } }),
    storyBead({ id: 'ex-vault-0n9-4', status: 'open', assignee: null, metadata: { story: 'vault-0n9-4', story_file: 'vault-0n9-4.md' } }), ...spikes]);
  const t = { root, team, plan, bd, verify: VERIFY };
  const v = (...x) => t.verify(...x);
  t.who = (roleId, n = '') => ({ root, team, roleId, instance: `${roleId}${n}`, actor: `dev@pc/${roleId}${n}` });
  t.run = (role, argv) => assumptions(argv, { bd, who: t.who(role), verifyRecord: v });
  t.claim = (id, over = {}) => gateChecks({ command: `bd update ${id} --claim`, roleId: 'builder', actor: 'dev@pc/builder-1', instance: 'builder-1', bd, root, team, verifyRecord: v, ...over });
  t.dm = (command) => gateChecks({ command, roleId: 'delivery-lead', actor: 'dm@pc/delivery-lead', instance: 'delivery-lead', bd, root, team, verifyRecord: v });
  t.ready = (id) => ready([id, '--record'], { bd, who: t.who('delivery-lead'), verifyRecord: v });
  let n = 0;
  t.capture = (text, spike = 'ex-vault-spike-a-8') => { const f = path.join(root, '.delivery', 'evidence', 'artifacts', spike, `c${++n}.txt`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
  t.rcProbe = (observed, spike = 'ex-vault-spike-a-8') => t.run('reality-checker', ['probe', spike, '--host', 'chatgpt.com plain chat', '--observed', observed, '--artifact', t.capture(observed, spike)]);
  t.json = (name, obj) => { const f = path.join(root, name); fs.writeFileSync(f, typeof obj === 'string' ? obj : JSON.stringify(obj)); return f; };
  t.write = (...r) => fs.writeFileSync(A.fileOf(root, 'vault'), register(...r));
  return t;
}

const A8 = (status = 'assumed', evidence = '') => row('A-8', FILE_HANDOFF, 'external-host', 'vault-0n9-3#1 vault-0n9-3#2', status, evidence);
const A10 = (status = 'assumed', evidence = '', kind = 'internal') => row('A-10', PASTE, kind, 'vault-0n9-3#1', status, evidence, 'DM');
const RECORDING = { source: 'chatgpt.com plain chat', recorded_at: '2026-10-12T14:09:00Z', recorded_by: 'reality-checker', exchanges: [{ request: { tool: 'import', text: 'name,count' }, response: { lines: 5000 } }] };

// observed and acknowledged: the normal flow through the real host
function observeAndAck(t) {
  const p = t.rcProbe('an https download link');
  assert.equal(t.run('product-manager', ['observe', 'A-8', '--evidence', p.row.id]).code, 0);
  assert.equal(t.run('product-manager', ['ack', 'ex-vault-spike-a-8', '--result', p.row.id, '--decision', 'build the download intake']).code, 0);
  return p;
}

test('R-14: materialise makes spike-a-8 with its decision rule, blocking the intake, whatever its status', () => {
  const t = setup([A8()]);
  const spike = t.plan.beads.find((b) => b.id === 'ex-vault-spike-a-8');
  assert.equal(spike.metadata.assumption, 'A-8');
  assert.match(spike.metadata.decision_rule, /local path or nothing: change the design/);
  assert.equal(spike.metadata.decision_owner, 'PM');
  assert.ok(t.plan.deps.some((d) => d.id === 'ex-vault-0n9-3' && d.blockedBy === 'ex-vault-spike-a-8'));
  assert.ok(!t.plan.deps.some((d) => d.id === 'ex-vault-0n9-4' && d.blockedBy === 'ex-vault-spike-a-8'), 'only the stories it sits on');
  const bare = setup([A8()], { arch: '' });
  assert.ok(bare.plan.warnings.some((w) => /spike a-8 for A-8: no decision rule/.test(w)));
  // observed without a Spikes row: the spike stays in the plan, since its evidence and ack live on it (Copilot 952)
  assert.ok(setup([A8('observed', 'ev-ex-vault-0n9-3-1')], { arch: '' }).plan.beads.some((b) => b.id === 'ex-vault-spike-a-8'));
  assert.ok(!setup([row('A-1', 'Sixty seconds is enough', 'internal', 'vault-0n9-3#1')], { arch: '' }).plan.beads.some((b) => b.labels.includes('spike')));
});

test('R-14: add is the Product or Delivery Manager\'s, numbers the next A-n and starts it assumed', () => {
  const t = setup([A8()]);
  const r0 = t.run('builder', ['add', '--statement', 'x', '--kind', 'internal', '--criteria', 'vault-0n9-3#1', '--owner', 'DM']);
  assert.equal(r0.code, 1);
  assert.deepEqual(reasonProblems(r0.out), []);
  assert.equal(t.run('product-manager', ['add', '--statement', 'ChatGPT shows all 81 tools of the connector', '--kind', 'external-host', '--criteria', 'vault-0n9-4', '--owner', 'PM']).code, 0);
  const a = A.loadRegister(t.root, 'vault').rows.find((x) => x.id === 'A-9');
  assert.deepEqual([a.kind, a.status, a.criteria], ['external-host', 'assumed', [{ story: 'vault-0n9-4', ns: [] }]]);
  assert.equal(t.run('product-manager', ['add', '--statement', 'x', '--kind', 'guess', '--criteria', 'vault-0n9-3', '--owner', 'PM']).code, 2);
  assert.match(t.run('chief-of-staff', ['list', '--plain']).out, /Show the collection summary: blocked until we check whether ChatGPT shows all 81 tools/);
});

test('R-15 replay: the #478 intake is claimed while the file hand-off is only assumed: refused (D4) naming the spike, in two lines', async () => {
  const t = setup([A8()]);
  const g = await t.claim('ex-vault-0n9-3');
  assert.match(g.deny, /D4: criterion 1, 2 rests on A-8, not yet observed in the real host: run spike ex-vault-spike-a-8 first/);
  assert.match(g.deny.split('\n')[1], /Message the Delivery Manager: ex-vault-0n9-3 cannot start, it waits on spike ex-vault-spike-a-8/);
  assert.deepEqual(reasonProblems(g.deny), []);
  assert.equal((await t.claim('ex-vault-0n9-4')).deny, null, 'the story that does not rest on it is not held');
  const r = await t.ready('ex-vault-0n9-3');
  assert.equal(r.code, 1);
  assert.match(r.out, /block D4 assumption-unobserved/);
  assert.equal(t.bd.show('ex-vault-0n9-3').metadata.ready_hash, undefined);
  // the file pre-check the stories skill uses reads the register too (Copilot 964)
  const f = await ready(['--story', path.join(t.root, '.delivery', 'stories', 'vault-0n9-3.md'), '--initiative', 'vault'], { bd: t.bd, who: t.who('delivery-lead') });
  assert.equal(f.code, 1);
  assert.match(f.out, /D4 assumption-unobserved/);
  assert.equal(t.run('chief-of-staff', ['list', '--plain']).out.split('\n')[0], 'Import a collection by dropping a CSV in the chat: blocked until we check whether the ChatGPT app passes an attached file to the tool as an https download link');
});

test('R-15: other kinds only warn: the manifest extensions block assumed, an internal choice refuted', async () => {
  const t = setup([row('A-3', 'The connector manifest accepts an extensions block', 'platform', 'vault-0n9-3#1', 'assumed', '', 'DM')]);
  const g = await t.claim('ex-vault-0n9-3');
  assert.equal(g.deny, null);
  assert.ok(g.warnings.some((w) => w.kind === 'assumption-unobserved' && w.rule === 'R-15' && /A-3 \(platform\)/.test(w.detail)));
  // a refuted internal assumption warns, and its area is not paused
  const u = setup([A10()]);
  u.bd.beads.get('ex-vault-spike-a-10').assignee = 'dev@pc/builder';
  const p = u.run('builder', ['probe', 'ex-vault-spike-a-10', '--host', 'localhost', '--observed', 'the paste is cut at 4,096 characters', '--artifact', u.capture('cut', 'ex-vault-spike-a-10')]);
  assert.equal(u.run('builder', ['refute', 'A-10', '--evidence', p.row.id]).code, 0);
  const c = await u.claim('ex-vault-0n9-3');
  assert.equal(c.deny, null);
  assert.ok(c.warnings.some((w) => w.kind === 'assumption-refuted' && w.rule === 'R-15'));
  assert.equal((await u.claim('ex-vault-0n9-4')).deny, null);
});

test('R-16/R-15 replay: R1 shows a local path; A-8 is refuted; the intake stops and its area pauses until the design changes and ready is re-recorded', async () => {
  const t = setup([A8()]);
  t.bd.beads.get('ex-vault-spike-a-8').assignee = 'dev@pc/builder';
  const local = t.run('builder', ['probe', 'ex-vault-spike-a-8', '--host', 'localhost', '--observed', 'x', '--artifact', t.capture('x')]);
  assert.match(local.out, /only the Reality Checker's probe in the real host observes it, never a twin/);
  assert.deepEqual(reasonProblems(local.out), []);
  const p = t.rcProbe('the tool got a local Windows path (C:\\fakepath\\collection.csv), not an https link');
  assert.equal(p.code, 0, p.out);
  const r = t.run('product-manager', ['refute', 'A-8', '--evidence', p.row.id]);
  assert.match(r.out, /andon on ex-vault-0n9-3/);
  assert.ok(W.list(t.root).some((w) => w.kind === 'assumption-refuted' && w.bead === 'ex-vault-0n9-3'));
  const g = await t.claim('ex-vault-0n9-3');
  assert.match(g.deny, /D4: criterion 1, 2 rests on A-8, refuted by ev-ex-vault-spike-a-8-1/);
  assert.deepEqual(reasonProblems(g.deny), []);
  assert.match((await t.claim('ex-vault-0n9-4')).deny, /area collection is paused: ex-vault-0n9-3 rests on refuted A-8/);
  t.bd.update('ex-vault-0n9-4', { addLabels: ['bug'] });
  assert.equal((await t.claim('ex-vault-0n9-4')).deny, null, 'a fix story goes on in a paused area');
  t.bd.update('ex-vault-0n9-4', { removeLabels: ['bug'] });
  // B3: a refuted assumption is not observed again by a later probe, the Reality Checker's included
  const again = t.rcProbe('an https link this time');
  const o = t.run('product-manager', ['observe', 'A-8', '--evidence', again.row.id]);
  assert.match(o.out, /A-8 was refuted; a later probe does not observe it again/);
  assert.deepEqual(reasonProblems(o.out), []);
  // the design changes: the intake asks the player to paste the CSV, resting on an internal choice
  assert.equal(t.run('product-manager', ['retire', 'A-8', '--reason', 'paste-in replaces the file hand-off']).code, 0);
  assert.equal(t.run('product-manager', ['add', '--statement', PASTE, '--kind', 'internal', '--criteria', 'vault-0n9-3#1', '--owner', 'DM']).code, 0);
  assert.equal((await t.claim('ex-vault-0n9-4')).deny, null, 'the area resumes once no story rests on the refuted assumption');
  const rr = await t.ready('ex-vault-0n9-3');
  assert.equal(rr.code, 0, rr.out);
  assert.deepEqual(t.bd.show('ex-vault-0n9-3').metadata.ready_assumptions, ['A-9']);
  assert.ok(!W.list(t.root).some((w) => w.kind === 'assumption-refuted' && w.bead === 'ex-vault-0n9-3' && !w.acked_by), 'the re-recorded ready resolves the hold (Copilot 986)');
  assert.equal((await t.claim('ex-vault-0n9-3')).deny, null);
});

test('B3: a reopened assumption is observed only by a Reality Checker probe newer than the reopen', async () => {
  const t = setup([A8()]);
  const p = t.rcProbe('a local path');
  t.run('product-manager', ['refute', 'A-8', '--evidence', p.row.id]);
  const later = t.rcProbe('an https link');
  assert.equal(t.run('delivery-lead', ['reopen', 'A-8']).code, 1, 'reopen is the Product Manager\'s');
  assert.equal(t.run('product-manager', ['reopen', 'A-8']).code, 0);
  assert.equal(A.loadRegister(t.root, 'vault').rows[0].status, 'assumed');
  assert.match(t.run('product-manager', ['observe', 'A-8', '--evidence', later.row.id]).out, /reopened after ev-ex-vault-spike-a-8-2/);
  const fresh = t.rcProbe('an https link, after the fix on their side');
  assert.equal(t.run('product-manager', ['observe', 'A-8', '--evidence', fresh.row.id]).code, 0);
});

test('D4 andon: a story made ready on A-8, refuted later, stays held until ready is re-recorded on the new design', async () => {
  const t = setup([A8()]);
  observeAndAck(t);
  assert.equal((await t.ready('ex-vault-0n9-3')).code, 0);
  assert.deepEqual(t.bd.show('ex-vault-0n9-3').metadata.ready_assumptions, ['A-8']);
  const p2 = t.rcProbe('a local path after their update');
  assert.equal(t.run('product-manager', ['refute', 'A-8', '--evidence', p2.row.id]).code, 0);
  assert.equal(t.run('product-manager', ['retire', 'A-8', '--reason', 'paste-in']).code, 0);
  assert.match((await t.claim('ex-vault-0n9-3')).deny, /ready was recorded on A-8, since refuted/);
  assert.match((await t.claim('ex-vault-0n9-4')).deny, /area collection is paused/);
  assert.equal((await t.ready('ex-vault-0n9-3')).code, 0);
  assert.equal((await t.claim('ex-vault-0n9-3')).deny, null);
});

test('R-16 replay: the result waits for its decision owner\'s acknowledgement, which names that result and post-dates it', async () => {
  const t = setup([A8()]);
  const p = t.rcProbe('an https download link');
  assert.equal(t.run('reality-checker', ['observe', 'A-8', '--evidence', p.row.id]).code, 1, 'the Reality Checker records, it does not settle');
  assert.equal(t.run('spike-researcher', ['observe', 'A-8', '--evidence', p.row.id]).code, 0);
  const g = await t.claim('ex-vault-0n9-3');
  assert.match(g.deny, /D4: spike ex-vault-spike-a-8 for A-8 has no acknowledgement of its result from its decision owner \(PM\)/);
  assert.equal(t.run('builder', ['ack', 'ex-vault-spike-a-8', '--result', p.row.id, '--decision', 'build']).code, 1);
  // the declared owner only: the Delivery Manager cannot acknowledge a PM-owned spike (Copilot 923)
  const dm = t.run('delivery-lead', ['ack', 'ex-vault-spike-a-8', '--result', p.row.id, '--decision', 'build']);
  assert.match(dm.out, /decision owner is the Product Manager/);
  assert.deepEqual(reasonProblems(dm.out), []);
  assert.equal(t.run('product-manager', ['ack', 'ex-vault-spike-a-8', '--decision', 'build']).code, 2, 'an ack names its result');
  assert.equal(t.run('product-manager', ['ack', 'ex-vault-spike-a-8', '--result', p.row.id, '--decision', 'build the download intake']).code, 0);
  assert.equal((await t.claim('ex-vault-0n9-3')).deny, null);
  // a newer result settles the assumption: the old acknowledgement does not cover it (Copilot 929)
  const p2 = t.rcProbe('an https link that expires in 5 minutes');
  assert.equal(t.run('product-manager', ['observe', 'A-8', '--evidence', p2.row.id]).code, 0);
  assert.match((await t.claim('ex-vault-0n9-3')).deny, /no acknowledgement of its result/);
  // a DM ack row written by hand for a PM spike does not count either (read side of 923)
  const rows = A.spikeState(t.root, t.bd.show('ex-vault-spike-a-8')).rows;
  assert.equal(A.ackOf(rows, p2.row, 'product-manager'), null);
  assert.ok(A.ackOf([...rows, { type: 'ack', result: p2.row.id, seq: 99, by: 'product-manager' }], p2.row, 'product-manager'));
  assert.equal(A.ackOf([...rows, { type: 'ack', result: p2.row.id, seq: 99, by: 'delivery-lead' }], p2.row, 'product-manager'), null);
});

test('R-16: a spike that decides scope is acknowledged only on the owner\'s record scoped to it, re-verified at the claim', async () => {
  const t = setup([row('A-8', FILE_HANDOFF, 'external-host', 'vault-0n9-3', 'assumed', '', 'owner')], { arch: '' });
  const p = t.rcProbe('an https link');
  assert.equal(t.run('product-manager', ['observe', 'A-8', '--evidence', p.row.id]).code, 0);
  const ack = (rec) => t.run('delivery-lead', ['ack', 'ex-vault-spike-a-8', '--result', p.row.id, '--decision', 'keep the intake in scope', ...(rec ? ['--record', rec] : [])]);
  const none = ack(null);
  assert.match(none.out, /cite the owner's record/);
  assert.deepEqual(reasonProblems(none.out), []);
  assert.match(ack('dec-x-1').out, /dec-x-1 does not verify/);
  assert.match(ack('dec-chief-of-staff-31').out, /not scoped to ex-vault-spike-a-8 or A-8/);
  assert.match(t.run('chief-of-staff', ['list', '--plain']).out, /waiting for your decision: we checked whether the ChatGPT app passes/);
  assert.equal(ack('dec-chief-of-staff-30').code, 0);
  assert.equal((await t.claim('ex-vault-0n9-3')).deny, null);
  assert.equal(t.run('chief-of-staff', ['list', '--plain']).out, 'Nothing is waiting on a check of the outside world or on a decision about one.');
  // the record still verifies but is no longer scoped to this spike: it no longer counts at the claim
  t.verify = () => scoped(['ex-vault-spike-other']);
  assert.match((await t.claim('ex-vault-0n9-3')).deny, /no acknowledgement of its result from its decision owner \(owner\)/);
  t.verify = () => ({ ok: false, error: 'revoked' });
  assert.match((await t.claim('ex-vault-0n9-3')).deny, /no acknowledgement of its result from its decision owner \(owner\)/);
});

test('a story starts on the owner\'s decision as it stands, also once its spike is closed; a finished one is left alone', async () => {
  const t = setup([row('A-8', FILE_HANDOFF, 'external-host', 'vault-0n9-3 vault-0n9-4', 'assumed', '', 'owner')], { arch: '' });
  const p = t.rcProbe('an https link');
  assert.equal(t.run('product-manager', ['observe', 'A-8', '--evidence', p.row.id]).code, 0);
  const ack = (rec) => t.run('delivery-lead', ['ack', 'ex-vault-spike-a-8', '--result', p.row.id, '--decision', 'keep it', '--record', rec]);
  assert.equal(ack('dec-chief-of-staff-30').code, 0);
  t.bd.update('ex-vault-spike-a-8', { status: 'closed' });
  Object.assign(t.bd.beads.get('ex-vault-spike-a-8'), { status: 'closed', closed_at: '2026-10-14T09:00:00Z' });
  assert.equal((await t.claim('ex-vault-0n9-3')).deny, null);
  // the first story is finished, then the owner decides anew
  const done = t.bd.beads.get('ex-vault-0n9-3');
  Object.assign(done, { status: 'in_progress', metadata: { ...done.metadata, story: 'vault-0n9-3', deployed_sha: 'd478aa11', deployed_at: '2026-10-14T10:00:00Z' } });
  const plain = () => t.run('chief-of-staff', ['list', '--plain']).out;
  t.verify = (root, id) => (id === 'dec-chief-of-staff-30' ? { ...scoped(['ex-vault-spike-a-8']), notes: [`${id} was superseded by dec-chief-of-staff-32 at 2026-10-15T09:00:00Z`] } : id === 'dec-chief-of-staff-32' ? scoped(['ex-vault-spike-a-8']) : { ok: false });
  assert.match((await t.claim('ex-vault-0n9-4')).deny, /no acknowledgement of its result from its decision owner \(owner\)/);
  assert.match((await t.ready('ex-vault-0n9-4')).out, /no acknowledgement of its result from its decision owner \(owner\)/);
  assert.doesNotMatch(String((await t.dm("bd close ex-vault-0n9-3 --reason 'x'")).deny), /D4|acknowledg/, 'the close of a story already built does not ask');
  assert.equal(plain().split('\n').length, 2);
  done.status = 'closed';
  assert.equal(plain().split('\n').length, 1, 'a closed story waits on no decision');
  const b = t.bd.show('ex-vault-0n9-3');
  assert.deepEqual([b.status, b.labels], ['closed', done.labels]);
  // the newer decision is acknowledged on the closed spike as on an open one
  assert.equal(ack('dec-chief-of-staff-32').code, 0);
  assert.doesNotMatch(String((await t.claim('ex-vault-0n9-4')).deny), /acknowledgement/);
});

test('R-16 replay: "prove before building" overruled: the cancelled probe; the spike closes only with a result and its acknowledgement', async () => {
  const t = setup([A8()]);
  const close = () => t.dm('bd close ex-vault-spike-a-8 --reason "cancelled: build on the docs"');
  let g = await close();
  assert.match(g.deny, /Close of ex-vault-spike-a-8 refused \(D4\): it has no result row, and it answers A-8, an external host/);
  assert.deepEqual(reasonProblems(g.deny), []);
  const p = t.rcProbe('a local path');
  assert.match((await close()).deny, /its decision owner has not acknowledged the result/);
  // without the spike label the gate still applies: it keys on the protected assumption field (Copilot 888)
  t.bd.update('ex-vault-spike-a-8', { removeLabels: ['spike'] });
  assert.match((await close()).deny, /refused \(D4\)/);
  // nor is it deleted while a story rests on it, the Delivery Manager included
  g = await t.dm('bd delete ex-vault-spike-a-8 --force');
  assert.match(g.deny, /Delete of ex-vault-spike-a-8 refused \(D4\): ex-vault-0n9-3 still rest on A-8/);
  assert.deepEqual(reasonProblems(g.deny), []);
  t.run('product-manager', ['ack', 'ex-vault-spike-a-8', '--result', p.row.id, '--decision', 'change the design to paste-in']);
  assert.equal((await close()).deny, null);
  t.bd.beads.set('ex-vault-spike-9', { id: 'ex-vault-spike-9', title: 'Spike 9', status: 'open', labels: ['spike'], metadata: { question: 'q' } });
  assert.ok((await t.claim('ex-vault-spike-9')).warnings.some((w) => w.kind === 'spike-fields' && /decision, decision rule/.test(w.detail)));
});

test('R-18 replay: #478\'s twin built from the docs is not evidence; a twin counts only for internal and platform kinds, from a recording it binds', async () => {
  const t = setup([A8(), A10()]);
  t.bd.beads.get('ex-vault-spike-a-8').assignee = 'dev@pc/builder';
  t.bd.beads.get('ex-vault-spike-a-10').assignee = 'dev@pc/builder';
  // an external host: never through a twin, however good the recording (ruling)
  const ext = t.run('builder', ['probe', 'ex-vault-spike-a-8', '--host', 'twin', '--observed', 'https', '--artifact', t.capture('14 passing'), '--twin', t.json('rec.json', RECORDING)]);
  assert.match(ext.out, /never a twin/);
  assert.match(t.run('reality-checker', ['probe', 'ex-vault-spike-a-8', '--host', 'twin', '--observed', 'https', '--artifact', t.capture('x'), '--twin', t.json('rec.json', RECORDING)]).out, /never a twin/, 'not even the Reality Checker\'s');
  assert.match((await t.claim('ex-vault-0n9-3')).deny, /not yet observed in the real host/);
  // an internal choice: a twin written from the docs does not count, and its row cannot be acknowledged (Copilot 936)
  const probe = (twin) => t.run('builder', ['probe', 'ex-vault-spike-a-10', '--host', 'twin', '--observed', 'the paste arrives whole', '--artifact', t.capture('ok', 'ex-vault-spike-a-10'), '--twin', twin]);
  const docs = probe(t.json('docs.json', { note: 'written from the Apps SDK docs', exchanges: [{ request: { a: 1 }, response: { b: 2 } }] }));
  assert.match(docs.out, /does not count: the recording names no source/);
  assert.ok(W.list(t.root).some((w) => w.kind === 'twin-unrecorded' && w.rule === 'R-18'));
  assert.match(t.run('builder', ['observe', 'A-10', '--evidence', docs.row.id]).out, /an assumption, not evidence \(R-18\)/);
  assert.match(t.run('delivery-lead', ['ack', 'ex-vault-spike-a-10', '--result', docs.row.id, '--decision', 'build']).out, /not a counting result/);
  assert.equal(A.latestResult([docs.row]), null);
  // each part of the recording is required (I4: pairs, date, recorder), and JSON null is refused cleanly (Copilot 975)
  for (const [bad, why] of [[{ ...RECORDING, exchanges: [{}] }, /no captured request and response/], [{ ...RECORDING, exchanges: [{ request: {}, response: {} }] }, /no captured request and response/],
    [{ ...RECORDING, recorded_at: 'yesterday' }, /no capture date/], [{ ...RECORDING, recorded_by: undefined }, /names no recorder/], ['null', /not a JSON object/]]) {
    assert.match(probe(t.json('bad.json', bad)).out, why);
  }
  const good = probe(t.json('rec.json', RECORDING));
  assert.deepEqual([good.row.counts, good.row.recorded_by, good.row.recorded_at, good.row.recording_sha256.length], [true, 'reality-checker', RECORDING.recorded_at, 64]);
  // the builder settles only the spike it holds (I4)
  t.bd.beads.get('ex-vault-spike-a-10').assignee = 'dev@pc/builder-2';
  assert.match(t.run('builder', ['observe', 'A-10', '--evidence', good.row.id]).out, /a builder settles only the assumption of the spike it holds/);
  t.bd.beads.get('ex-vault-spike-a-10').assignee = 'dev@pc/builder';
  assert.equal(t.run('builder', ['observe', 'A-10', '--evidence', good.row.id]).code, 0);
  // a data assumption is not settled by a twin either
  assert.match(A.observationProblem({ ...good.row }, { id: 'A-10', kind: 'data' }), /counts only for internal and platform/);
});

test('B1: the gates re-verify the register: a status without a valid evidence row is assumed', async () => {
  const t = setup([A8('observed', 'ev-bogus-1')]);
  const g = await t.claim('ex-vault-0n9-3');
  assert.match(g.deny, /not yet observed in the real host/);
  assert.ok(g.warnings.some((w) => w.kind === 'assumption-unverified' && /A-8 says observed, but/.test(w.detail)));
  // a refuted status with no row behind it is assumed too: D4 still, no area pause
  t.write(A8('refuted', 'ev-ex-vault-spike-a-8-7'));
  assert.match((await t.claim('ex-vault-0n9-3')).deny, /not yet observed/);
  assert.equal((await t.claim('ex-vault-0n9-4')).deny, null);
  // a valid probe of another initiative's A-8 does not observe this one (Copilot 915)
  t.bd.beads.set('ex-shop-spike-a-8', { id: 'ex-shop-spike-a-8', title: 's', status: 'open', labels: ['spike'], metadata: { roadmap_ref: 'shop/roadmap.md@abc phase 1', assumption: 'A-8' } });
  const full = require('./lib/gates.js').appendEvidence(t.root, 'ex-shop-spike-a-8', { type: 'probe', assumption: 'A-8', via: 'host', counts: true, by: 'reality-checker' });
  t.bd.beads.get('ex-shop-spike-a-8').metadata.evidence_head = full.head;
  assert.match(A.evidenceOf(t.root, t.bd, 'vault', { id: 'A-8', kind: 'external-host' }, full.id).why, /on a bead of another initiative/);
  assert.equal(A.evidenceOf(t.root, t.bd, 'shop', { id: 'A-8', kind: 'external-host' }, full.id).why, null);
  // a row that is not a probe, by anyone, is not an observation
  assert.match(A.observationProblem({ id: 'ev-x-1', type: 'row', by: 'reality-checker', via: 'reality-check' }, { id: 'A-8', kind: 'external-host' }), /not a probe in the real host/);
});

test('retire: only a refuted row; a retired cell on any other row leaves its links live', async () => {
  const t = setup([A8()]);
  const r = t.run('product-manager', ['retire', 'A-8', '--reason', 'skip the spike']);
  assert.match(r.out, /only a refuted assumption with live links is retired \(A-8 is assumed\)/);
  assert.deepEqual(reasonProblems(r.out), []);
  t.write(row('A-8', FILE_HANDOFF, 'external-host', 'retired: vault-0n9-3#1', 'assumed'));
  const g = await t.claim('ex-vault-0n9-3');
  assert.match(g.deny, /not yet observed in the real host/);
  assert.ok(g.warnings.some((w) => /retired links but is assumed, so they stay live/.test(w.detail)));
});

test('Copilot 911: a child of another story in a paused area is refused too, unless it is a fix', async () => {
  const t = setup([A8()]);
  const p = t.rcProbe('a local path');
  t.run('product-manager', ['refute', 'A-8', '--evidence', p.row.id]);
  t.bd.beads.set('ex-vault-0n9-4.1', { id: 'ex-vault-0n9-4.1', title: 'part', status: 'open', parent: 'ex-vault-0n9-4', labels: [], metadata: { criterion: 1 } });
  assert.match((await t.claim('ex-vault-0n9-4.1')).deny, /area collection is paused: ex-vault-0n9-3 rests on refuted A-8/);
  t.bd.update('ex-vault-0n9-4.1', { addLabels: ['bug'] });
  assert.equal((await t.claim('ex-vault-0n9-4.1')).deny, null);
});

test('Copilot 929: a reopened internal assumption is observed again only by the Reality Checker', () => {
  const t = setup([A10()]);
  t.bd.beads.get('ex-vault-spike-a-10').assignee = 'dev@pc/builder';
  const local = (obs) => t.run('builder', ['probe', 'ex-vault-spike-a-10', '--host', 'localhost', '--observed', obs, '--artifact', t.capture(obs, 'ex-vault-spike-a-10')]).row;
  t.run('builder', ['refute', 'A-10', '--evidence', local('cut at 4,096').id]);
  assert.equal(t.run('product-manager', ['reopen', 'A-10']).code, 0);
  const fresh = local('whole this time');
  assert.match(t.run('builder', ['observe', 'A-10', '--evidence', fresh.id]).out, /A-10 was reopened: only the Reality Checker's probe in the real host observes it again/);
  // refuting it again needs no Reality Checker
  assert.equal(t.run('builder', ['refute', 'A-10', '--evidence', local('cut again').id]).code, 0);
});

test('Copilot 884: register writes are serialized; a held lock refuses rather than overwrites', () => {
  const t = setup([A8()]);
  const lock = `${A.fileOf(t.root, 'vault')}.lock`;
  fs.writeFileSync(lock, '');
  const before = fs.readFileSync(A.fileOf(t.root, 'vault'), 'utf8');
  const r = t.run('product-manager', ['add', '--statement', 'x', '--kind', 'internal', '--criteria', 'vault-0n9-3#1', '--owner', 'DM', '--initiative', 'vault']);
  assert.equal(r.code, 1);
  assert.match(r.out, /held by another writer/);
  assert.deepEqual(reasonProblems(r.out), []);
  assert.equal(fs.readFileSync(A.fileOf(t.root, 'vault'), 'utf8'), before);
  fs.unlinkSync(lock);
  assert.equal(t.run('product-manager', ['add', '--statement', 'x', '--kind', 'internal', '--criteria', 'vault-0n9-3#1', '--owner', 'DM']).code, 0);
  assert.ok(!fs.existsSync(lock), 'the lock is released');
});

test('B2: a child bead of a story resting on an assumed external host is refused for its criterion, or for all when it names none', async () => {
  const t = setup([row('A-8', FILE_HANDOFF, 'external-host', 'vault-0n9-3#1')]);
  const child = (criterion) => ({ id: `ex-vault-0n9-3.${criterion || 'x'}`, title: 'part', status: 'open', parent: 'ex-vault-0n9-3', labels: [], metadata: criterion ? { criterion } : {} });
  for (const c of [1, null]) t.bd.beads.set(child(c).id, child(c));
  assert.match((await t.claim('ex-vault-0n9-3.1')).deny, /its story ex-vault-0n9-3: criterion 1 rests on A-8, not yet observed/);
  assert.match((await t.claim('ex-vault-0n9-3.x')).deny, /not yet observed/);
  t.bd.beads.set('ex-vault-0n9-3.2', child(2));
  assert.equal((await t.claim('ex-vault-0n9-3.2')).deny, null, 'criterion 2 does not rest on it');
});

test('Copilot 864: each story in an area is read against its own initiative\'s register', async () => {
  const t = setup([A8()]);
  const p = t.rcProbe('a local path');
  t.run('product-manager', ['refute', 'A-8', '--evidence', p.row.id]);
  t.run('product-manager', ['retire', 'A-8', '--reason', 'moved on']);
  // another initiative's story, ready on its own A-8 (an internal choice there), shares the area
  fs.mkdirSync(path.join(t.root, '.delivery', 'initiatives', 'shop'), { recursive: true });
  fs.writeFileSync(A.fileOf(t.root, 'shop'), register(row('A-8', 'Shop claim', 'internal', 'shop-1')));
  t.bd.beads.set('ex-shop-1', storyBead({ id: 'ex-shop-1', status: 'open', assignee: null, metadata: { roadmap_ref: 'shop/roadmap.md@abc phase 1', story: 'shop-1', ready_assumptions: ['A-8'] } }));
  assert.equal((await t.claim('ex-vault-0n9-4')).deny, null);
  assert.equal(t.run('chief-of-staff', ['list', '--plain']).code, 0, 'list --plain reads every initiative');
});

test('list --plain: no register says so and exits 0; a story without a title is not named by id', () => {
  const root = makeProject();
  const r = assumptions(['list', '--plain'], { bd: memBd([]), who: { root, roleId: 'chief-of-staff' } });
  assert.deepEqual([r.code, r.out], [0, 'No assumptions recorded.']);
  const t = setup([row('A-8', FILE_HANDOFF, 'external-host', 'vault-0n9-77')]);
  assert.match(t.run('chief-of-staff', ['list', '--plain']).out, /^A story not yet written up: blocked until/);
});

test('register parsing: criteria lists, malformed rows as problems, HAR recordings', () => {
  assert.deepEqual(A.criteriaOf('s-1#1 s-1#3, s-2'), [{ story: 's-1', ns: [1, 3] }, { story: 's-2', ns: [] }]);
  assert.equal(A.parseRegister(register(row('B-1', 'x', 'vibes', '', 'observed'))).problems.length, 4);
  const har = path.join(makeProject(), 'h.har');
  fs.writeFileSync(har, JSON.stringify({ log: { creator: { recorded_by: 'reality-checker' }, entries: [{ startedDateTime: '2026-10-12T14:09:00Z', request: { url: 'https://chatgpt.com/x' }, response: { status: 200 } }] } }));
  assert.equal(A.recordingProblem(har), null);
  const local = { id: 'ev-s-1', type: 'probe', assumption: 'A-8', by: 'builder', via: 'host', counts: true };
  assert.match(A.observationProblem(local, { id: 'A-8', kind: 'external-host' }), /not the Reality Checker's probe of the real host/);
  assert.equal(A.observationProblem(local, { id: 'A-8', kind: 'internal' }), null);
});

// ---- "build now, release after the check" (lib/before-check.js) ----
const BC = require('./lib/before-check.js');
const EARLY = 'ex-vault-0n9-3';
const ownerRec = (beads, labels) => ({ ok: true, chain: [{ kind: 'decision', scope: { beads, labels } }, { kind: 'input', source: 'human', text: '' }] });
const EARLY_RECORDS = {
  'dec-chief-of-staff-40': ownerRec([EARLY], ['before-check']),
  'dec-chief-of-staff-41': ownerRec([EARLY], []), // a yes, or a no, to something else
  'dec-chief-of-staff-42': ownerRec(['ex-vault-0n9-4'], ['before-check']),
  'dec-chief-of-staff-43': { ok: false, error: 'revoked' },
};
const withRecords = (t) => { t.verify = (root, id) => EARLY_RECORDS[id] || VERIFY(root, id); return t; };
const early = (t, record, more = ['--waits-for', 'A-8', '--check-on', 'the Reality Checker in ChatGPT, on a local build']) =>
  ready([EARLY, '--record', '--before-check', record, ...more], { bd: t.bd, who: t.who('delivery-lead'), verifyRecord: (...x) => t.verify(...x) });
const admits = (t) => require('./lib/daily-plan.js').claimReader(t.root, { bd: t.bd, team: t.team, verifyRecord: (...x) => t.verify(...x), ci: { red: false } }).admits(t.bd.show(EARLY));
const holds = (t, id = EARLY) => BC.mergeHold(t.root, [id], { bd: t.bd, team: t.team, verifyRecord: (...x) => t.verify(...x) });

test("before check: only the owner's yes for this item lets it start", async () => {
  const t = withRecords(setup([A8()]));
  const plain = await t.ready(EARLY);
  assert.equal(plain.code, 1);
  assert.match(plain.out, /block D4 assumption-unobserved/);
  assert.equal(admits(t), false);
  for (const [record, why] of [['dec-chief-of-staff-99', /does not verify/], ['dec-chief-of-staff-43', /does not verify/], ['dec-chief-of-staff-41', /not labelled before-check/], ['dec-chief-of-staff-42', /does not name ex-vault-0n9-3/]]) {
    const r = await early(t, record);
    assert.equal(r.code, 1, record);
    assert.match(r.out, why, record);
    assert.equal(t.bd.show(EARLY).metadata.before_check, undefined, record);
  }
  const unsaid = await early(t, 'dec-chief-of-staff-40', ['--waits-for', 'A-8']);
  assert.equal(unsaid.code, 1);
  assert.match(unsaid.out, /--check-on is missing.*split the item, or ask the owner/);
  const unknown = await early(t, 'dec-chief-of-staff-40', ['--waits-for', 'A-77', '--check-on', 'x']);
  assert.match(unknown.out, /A-77, which is not in the assumption register/);
  const ok = await early(t, 'dec-chief-of-staff-40');
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /warn D4 before-check: A-8 has no accepted answer/);
  assert.deepEqual(t.bd.show(EARLY).metadata.before_check, { record: 'dec-chief-of-staff-40', records: ['dec-chief-of-staff-40'], waits: ['A-8'], check_on: 'the Reality Checker in ChatGPT, on a local build' });
  assert.equal(admits(t), true);
  // the record taken back: no new start, and the release is still held
  t.verify = (root, id) => (id === 'dec-chief-of-staff-40' ? EARLY_RECORDS['dec-chief-of-staff-43'] : VERIFY(root, id));
  assert.equal(admits(t), false);
  assert.deepEqual(holds(t).holds.map((h) => h.id), ['A-8']);
});

test('before check: an open assumption the record does not cover still blocks, and holds', async () => {
  const other = row('A-9', 'The host keeps the file for an hour', 'external-host', 'vault-0n9-3#1', 'assumed', '', 'PM');
  const t = withRecords(setup([A8(), other]));
  const r = await early(t, 'dec-chief-of-staff-40');
  assert.equal(r.code, 1);
  assert.match(r.out, /block D4 assumption-unobserved: .*A-9/);
  assert.doesNotMatch(r.out, /block D4 .*A-8/);
  assert.deepEqual(holds(t).holds.map((h) => h.id), ['A-8', 'A-9']);
});

// the merge, as the Delivery Manager's session meets it: the role gate with a fake gh
function mergeSetup({ link = 'vault-0n9-3#1', metadata = {}, beads = {} } = {}) {
  const { harness } = require('./testing/role-harness.js');
  const H1 = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const pr = { headRefOid: H1, headRefName: 'team/builder-1', mergeable: 'MERGEABLE', statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    files: [{ path: 'src/import.js', additions: 12, deletions: 3 }], title: 'Import a dropped CSV', body: `Imports a CSV.\n\nRefs ${EARLY}\nDoc-impact: none (a test fixture)` };
  const h = harness({ beads: { [EARLY]: storyBead({ metadata: { story: 'vault-0n9-3', authors: [{ actor: 'dev@pc/builder-1', role: 'builder' }], ...metadata } }), ...beads }, prs: { 478: pr } });
  h.write = (where) => fs.writeFileSync(A.fileOf(h.root, 'vault'), register(row('A-8', FILE_HANDOFF, 'external-host', where)));
  h.write(link);
  h.head = H1;
  h.review = (inst, args) => h.bash(inst, `${h.script('review.js')} ${args}`);
  h.passed = () => { h.review('delivery-lead', 'request 478 --reviewer builder-2'); h.review('builder-2', `record 478 --head ${H1} --result pass --summary 'criteria hold; tests pass'`); };
  h.merge = () => h.bash('delivery-lead', `gh pr merge 478 -R example/example --match-head-commit ${H1} --squash`);
  return h;
}

test('before check: merge waits for the answer', () => {
  // never made ready, and linked in the register
  const h = mergeSetup();
  h.passed();
  const r = h.merge();
  assert.match(r.deny || '', /merge of PR 478 refused: PR 478 is held: ex-vault-0n9-3 waits for A-8, which has not been observed .*spike ex-vault-spike-a-8, run by the Reality Checker/);
  assert.notEqual(h.gh()[478].state, 'MERGED');
  // the link moved to another story: what the owner's record covers still holds it
  const moved = mergeSetup({ link: 'vault-0n9-4#1', metadata: { before_check: { record: 'dec-chief-of-staff-40', waits: ['A-8'], check_on: 'x' } } });
  moved.passed();
  assert.match(moved.merge().deny || '', /PR 478 is held: ex-vault-0n9-3 waits for A-8/);
  // a story that rests on nothing outside goes on as before
  const free = mergeSetup({ link: 'vault-0n9-4#1' });
  free.passed();
  assert.equal(free.merge().deny, null);
  // a register that cannot be read is not "nothing to wait for"
  const dark = mergeSetup({ link: 'vault-0n9-4#1' });
  dark.passed();
  fs.rmSync(A.fileOf(dark.root, 'vault'));
  fs.mkdirSync(A.fileOf(dark.root, 'vault'));
  assert.match(dark.merge().deny || '', /whether it waits for a check cannot be told: the register of vault cannot be read/);
});

test('before check: a bug under the held story is held with it, a linked fix of merged work is not', () => {
  const t = setup([A8()]);
  const shippedStory = storyBead({ id: 'ex-done', status: 'closed', labels: ['story', 'state-merged'], metadata: { story_file: 'vault-0n9-4.md', story: 'vault-0n9-4', merged_pr: '1', merged_sha: 'd478aa11' } });
  t.bd = memBd([storyBead({ metadata: { story: 'vault-0n9-3' } }), shippedStory,
    { id: 'ex-under', title: 'bug under', parent: EARLY, status: 'open', labels: ['bug'], metadata: { fixes: EARLY } },
    { id: 'ex-repair', title: 'repair', parent: EARLY, status: 'open', labels: ['bug'], metadata: { fixes: 'ex-done' } }]);
  assert.deepEqual(holds(t, 'ex-under').holds.map((h) => h.item), [EARLY]);
  assert.deepEqual(holds(t, 'ex-repair').holds, []);
});

// Five items of one pull request: two stories under one phase, two under another, both phases under one initiative, and a
// repair of shipped work; one phase waits for a check itself. bd answers as the CLI does, and each call is counted.
function fiveItems({ list = true, unread = [] } = {}) {
  const t = setup([A8(), row('A-9', 'The host keeps the file for an hour', 'external-host', 'vault-0n9-4#1')]);
  const waits = (...ids) => ({ record: 'dec-chief-of-staff-40', waits: ids, check_on: 'x' });
  const item = (id, parent, metadata = {}, more = {}) => ({ id, title: id, issue_type: 'task', status: 'open', labels: [], metadata, parent, ...more });
  const beads = new Map([item('ex-top', null), item('ex-p1', 'ex-top', { roadmap_ref: 'vault/1', before_check: waits('A-9', 'A-77') }), item('ex-p2', 'ex-top'),
    item('ex-a', 'ex-p1', { roadmap_ref: 'vault/1', story: 'vault-0n9-3' }), item('ex-b', 'ex-p1', { roadmap_ref: 'vault/1', story: 'vault-0n9-4' }),
    item('ex-c', 'ex-p2'), item('ex-d', 'ex-p2', { roadmap_ref: 'vault/1', before_check: waits('A-8') }),
    item('ex-shipped', null, { story: 'vault-0n9-9', merged_pr: '1', merged_sha: 'd478aa11' }, { status: 'closed', labels: ['story', 'state-merged'] }),
    item('ex-e', 'ex-p1', { fixes: 'ex-shipped' }, { labels: ['bug'] }), item('ex-f', 'ex-p1', { fixes: 'vault-0n9-9' }, { labels: ['bug'] })].map((b) => [b.id, b]));
  const calls = [];
  const bd = require('./lib/bd.js').makeBd({ cwd: t.root, run: (args) => {
    calls.push(args.slice(0, 2).join(' '));
    if (args[0] === 'list') { if (!list) throw new Error('Error: database is locked'); return JSON.stringify([...beads.values()].filter((b) => !args.includes('--label') || b.labels.includes(args[args.indexOf('--label') + 1]))); }
    if (unread.includes(args[1])) throw new Error('Error: database is locked');
    if (!beads.has(args[1])) throw new Error(`no issues found matching "${args[1]}"`);
    return JSON.stringify([beads.get(args[1])]);
  } });
  return { t, calls, bd, hold: (ids = ['ex-a', 'ex-b', 'ex-c', 'ex-d', 'ex-e']) => BC.mergeHold(t.root, ids, { bd, team: t.team }) };
}
const FIVE_HOLDS = [['ex-a', 'A-8'], ['ex-p1', 'A-9'], ['ex-p1', 'A-77'], ['ex-b', 'A-9'], ['ex-d', 'A-8']];

test('before check: the merge check reads the tracker once for five items with shared parents', () => {
  const f = fiveItems();
  const h = f.hold();
  assert.deepEqual(h.holds.map((x) => [x.item, x.id]), FIVE_HOLDS);
  assert.deepEqual(f.calls, ['list --json']);
  // an item that is not there holds nothing, and is asked for once
  f.calls.length = 0;
  assert.deepEqual(f.hold(['ex-gone', 'ex-c']), { holds: [], cannot: null });
  assert.deepEqual(f.calls, ['list --json', 'show ex-gone']);
});

test('before check: where the list fails each item is read by itself, a shared parent once, and one that cannot be read refuses', () => {
  const f = fiveItems({ list: false });
  const ids = ['ex-a', 'ex-b', 'ex-c', 'ex-d', 'ex-e'];
  assert.deepEqual(f.hold(ids).holds.map((x) => [x.item, x.id]), FIVE_HOLDS);
  assert.deepEqual(f.calls, ['list --json', ...['ex-a', 'ex-p1', 'ex-top', 'ex-b', 'ex-c', 'ex-p2', 'ex-d', 'ex-e', 'ex-shipped'].map((id) => `show ${id}`)]);
  for (const id of ['ex-c', 'ex-p2']) assert.deepEqual(fiveItems({ list: false, unread: [id] }).hold(ids), { holds: [], cannot: `${id} could not be read` });
  // the list worked and does not hold it: the same
  assert.deepEqual(fiveItems({ unread: ['ex-other'] }).hold(['ex-a', 'ex-other']), { holds: [], cannot: 'ex-other could not be read' });
  // with no register there is nothing it could wait for
  const none = fiveItems({ list: false, unread: ['ex-c'] });
  fs.rmSync(A.fileOf(none.t.root, 'vault'));
  assert.deepEqual(none.hold(['ex-c']), { holds: [], cannot: null });
});

test('before check: the holds, their order and their words are those of reading each item by itself', () => {
  assert.equal(BC.holdText(fiveItems().hold()), [
    `ex-a waits for A-8, which has not been observed ("${FILE_HANDOFF}"): spike ex-vault-spike-a-8, run by the Reality Checker (assumptions.js probe, in the real host)`,
    'ex-p1 waits for A-9, which has not been observed ("The host keeps the file for an hour"): spike ex-vault-spike-a-9, run by the Reality Checker (assumptions.js probe, in the real host)',
    'ex-p1 waits for A-77, which is not in the register: spike ex-vault-spike-a-77, run by the Reality Checker (assumptions.js probe, in the real host)',
    'ex-b waits for A-9, which has not been observed ("The host keeps the file for an hour"): spike ex-vault-spike-a-9, run by the Reality Checker (assumptions.js probe, in the real host)',
    `ex-d waits for A-8, which has not been observed ("${FILE_HANDOFF}"): spike ex-vault-spike-a-8, run by the Reality Checker (assumptions.js probe, in the real host)`].join('; '));
  // the repair of shipped work is held by nothing above it, whether it names the story's item or the story
  for (const id of ['ex-e', 'ex-f']) assert.deepEqual(fiveItems().hold([id]), { holds: [], cannot: null });
});

test('merge gate: the whole check reads the tracker once, however many of its steps ask', () => {
  const h = mergeSetup({ link: 'vault-0n9-4#1', beads: { 'ex-vault-ph1': { id: 'ex-vault-ph1' } } });
  h.passed();
  // the command as a session runs it, with a bd in front of the fake one that notes each call
  const bin = path.join(h.root, 'counting');
  const log = path.join(bin, 'calls');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'bd'), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${path.join(__dirname, 'testing', 'bd')}' "$@"\n`, { mode: 0o755 });
  const r = h.bash('delivery-lead', `PATH='${bin}':"$PATH" ${h.script('merge-gate.js')} check 478`);
  assert.equal(r.code, 0, r.deny || r.out);
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['list --json --limit 0 --all']);
});

test('before check: an accepted answer releases, a refuted one stops', async () => {
  const t = withRecords(setup([A8()]));
  assert.equal((await early(t, 'dec-chief-of-staff-40')).code, 0);
  const p = t.rcProbe('an https download link');
  assert.equal(t.run('product-manager', ['observe', 'A-8', '--evidence', p.row.id]).code, 0);
  assert.match(holds(t).holds[0].why, /has not accepted/);
  assert.equal(t.run('product-manager', ['ack', 'ex-vault-spike-a-8', '--result', p.row.id, '--decision', 'build the download intake']).code, 0);
  assert.deepEqual(holds(t), { holds: [], cannot: null });
  assert.equal(admits(t), true);

  const no = withRecords(setup([A8()]));
  assert.equal((await early(no, 'dec-chief-of-staff-40')).code, 0);
  const q = no.rcProbe('a local path');
  assert.equal(no.run('product-manager', ['refute', 'A-8', '--evidence', q.row.id]).code, 0);
  assert.match(holds(no).holds[0].why, /was refuted/);
  assert.equal(admits(no), false);
});

test('before check: the automatic job names the check, not the merge', () => {
  const h = mergeSetup();
  h.passed();
  const team = loadManifest(h.root).team;
  const bd = require('./lib/bd.js').makeBd({ cwd: h.root });
  const env = { ...process.env };
  process.env.BD_FAKE_STORE = h.store;
  process.env.PATH = `${path.join(__dirname, 'testing')}${path.delimiter}${process.env.PATH}`;
  try {
    const pulls = () => new Map([[478, h.head]]);
    require('./lib/roster.js').registerInstance(h.root, { instance: 'delivery-lead', session_id: 'gone', host: 'pc', model: 'sonnet', role_dir: h.roleDir('delivery-lead'), now: '2026-01-01T00:00:00Z' });
    const job = require('./lib/watchdog.js').read(h.root, { bd, team, live: [], pulls, now: new Date().toISOString(), installed: true });
    const said = job.stalls.filter((s) => s.kind === 'manager').map((s) => `${s.line} ${s.prompt}`).join('\n');
    assert.match(said, /PR 478 has a passing review and is held until a check answers/, JSON.stringify(job));
    assert.match(said, /do not merge it: .*waits for A-8.*spike ex-vault-spike-a-8/);
    assert.doesNotMatch(said, /then merge it/);
    const pass = require('./lib/role-watch.js');
    const lines = pass.lines(pass.pass(pass.read(h.root, { bd, team, live: [], pulls, now: new Date().toISOString() }))).join('\n');
    assert.match(lines, /PR 478 .* held, not to be merged: .*waits for A-8/);
    assert.doesNotMatch(lines, /PR 478 .*merge it \(merge-gate/);
    const day = require('./lib/daily-plan.js');
    const plan = day.items({ ...day.facts(h.root, { bd, team, live: [], now: new Date().toISOString() }), prs: { 'review passed': [478] }, held: { 478: 'it waits for A-8' } });
    assert.ok(plan.some((i) => /do not merge PR #478, it is held: it waits for A-8/.test(i.action)), JSON.stringify(plan.map((i) => i.action)));
    assert.ok(!plan.some((i) => /merge PR #478 through/.test(i.action)));
    const facts = day.facts(h.root, { bd, team, live: [], now: new Date().toISOString(), gh: () => h.gh()[478] });
    assert.match(facts.held[478] || '', /waits for A-8/, JSON.stringify(facts.prs));
  } finally {
    process.env.PATH = env.PATH;
    delete process.env.BD_FAKE_STORE;
  }
});

test('before check: only the exact reverse of a merged commit goes on as a revert', () => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'revert-'));
  const git = (...x) => require('child_process').execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...x], { cwd: dir, encoding: 'utf8' }).trim();
  const put = (f, body) => fs.writeFileSync(path.join(dir, f), body);
  const commit = (message) => { git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
  // every commit so far counts as a recorded merge, so each refusal below is for its own reason
  const every = () => git('log', '--all', '--format=%H').split('\n');
  git('init', '-q'); git('checkout', '-q', '-b', 'main');
  put('a.js', 'one\n'); commit('first');
  put('a.js', 'one\ntwo\n'); const merged = commit('second');
  git('checkout', '-q', '-b', 'back'); git('revert', '--no-edit', merged); const back = git('rev-parse', 'HEAD');
  assert.equal(BC.isRevert(dir, 'main', back, [merged]), true);
  put('b.js', 'new work\n'); const more = commit('more beside the revert');
  assert.equal(BC.isRevert(dir, 'main', more, every()), false);
  // not the same to the byte
  git('checkout', '-q', '-b', 'spaced', 'main'); git('revert', '--no-edit', merged); put('a.js', 'one  \n'); git('add', '-A'); git('commit', '-q', '--amend', '--no-edit');
  assert.equal(BC.isRevert(dir, 'main', git('rev-parse', 'HEAD'), every()), false);
  // taking the revert back brings the work in again, whatever the revert was called
  for (const message of ['Revert "second"', 'take it out']) {
    git('checkout', '-q', '-B', 'base', 'main'); git('revert', '--no-edit', merged); git('commit', '-q', '--amend', '-m', message);
    const out = git('rev-parse', 'HEAD');
    git('checkout', '-q', '-B', 'reland', 'base'); git('revert', '--no-edit', out);
    assert.equal(BC.isRevert(dir, 'base', git('rev-parse', 'HEAD'), every()), false, message);
  }
  // nor when other work landed in between, so the tree matches nothing before it
  git('checkout', '-q', '-B', 'base', 'main'); put('c.js', 'other\n'); commit('third'); git('revert', '--no-edit', merged);
  const later = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-B', 'reland', 'base'); git('revert', '--no-edit', later);
  assert.equal(BC.isRevert(dir, 'base', git('rev-parse', 'HEAD'), every()), false, 'the message says it is a revert');
  // only a recorded merge is taken back: a commit nobody merged as a pull request is not
  assert.equal(BC.isRevert(dir, 'main', back, []), false);
  // a back-out merged as a pull request, whatever it was called, is not taken back after other work either
  git('checkout', '-q', '-B', 'base2', 'main'); put('e.js', 'x\n'); commit('unrelated'); git('revert', '--no-edit', merged); git('commit', '-q', '--amend', '-m', 'take it out again');
  const apart = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-B', 'reland', 'base2'); git('revert', '--no-edit', apart);
  assert.equal(BC.isRevert(dir, 'base2', git('rev-parse', 'HEAD'), [merged, apart]), false, 'a recorded back-out');
  assert.equal(BC.isRevert(dir, 'base2', git('rev-parse', 'HEAD'), [apart]), true, 'nothing recorded that it backs out');
  // a back-out that was not exact (a file added, or an edit elsewhere in the same file) still takes the work back,
  // so undoing it brings the work in again
  const lines = (...changed) => ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((l, i) => changed[i] || l).join('\n') + '\n';
  git('checkout', '-q', '-B', 'long', 'main'); put('f.js', lines()); commit('f'); put('f.js', lines('work')); const work = commit('work');
  for (const [name, extra] of [['a file added', () => put('g.js', 'g\n')], ['the same file edited', () => put('f.js', lines(null, null, null, null, null, null, null, null, 'nine'))]]) {
    git('checkout', '-q', '-B', 'base3', work); git('revert', '--no-edit', work); extra(); git('add', '-A'); git('commit', '-q', '--amend', '-m', 'take it out');
    const inexact = git('rev-parse', 'HEAD');
    git('checkout', '-q', '-B', 'reland', 'base3'); git('revert', '--no-edit', inexact);
    assert.equal(BC.isRevert(dir, 'base3', git('rev-parse', 'HEAD'), [work, inexact]), false, name);
  }
  // an exact back-out is told though the same lines stand elsewhere in the file, where the patch could still be undone
  const part = (...more) => ['p', 'q', 'r', ...more, 's', 't', 'u'];
  const twins = (second) => [...part('x'), '1', '2', '3', '4', '5', '6', '7', ...second].join('\n') + '\n';
  git('checkout', '-q', '-B', 'twin', 'main'); put('h.js', twins(part())); commit('h'); put('h.js', twins(part('x'))); const added = commit('add the line'); put('i.js', 'between\n'); commit('other work');
  git('revert', '--no-edit', added); git('commit', '-q', '--amend', '-m', 'take it out'); const exact = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-B', 'reland', 'twin'); git('revert', '--no-edit', exact);
  assert.equal(BC.isRevert(dir, 'twin', git('rev-parse', 'HEAD'), [added, exact]), false, 'a twin of the lines');
  // a later change to the same lines is no back-out: it is taken back like any other
  git('checkout', '-q', '-B', 'base3', work); put('f.js', lines('better work')); const better = commit('improve');
  git('checkout', '-q', '-B', 'reland', 'base3'); git('revert', '--no-edit', better);
  assert.equal(BC.isRevert(dir, 'base3', git('rev-parse', 'HEAD'), [work, better]), true);
  git('checkout', '-q', '-b', 'says', 'main'); put('a.js', 'one\nthree\n'); const lie = commit(`Revert "second"\n\nThis reverts commit ${merged}.`);
  assert.equal(BC.isRevert(dir, 'main', lie, every()), false);
  assert.equal(BC.isRevert(null, 'main', back), false);
});

test('before check: what an item waits for changes only on a record it has not used', async () => {
  const two = [A8(), row('A-9', 'The host keeps the file for an hour', 'internal', 'vault-0n9-4#1', 'assumed', '', 'PM')];
  const t = withRecords(setup(two));
  const waits = (list) => ['--waits-for', list, '--check-on', 'x'];
  assert.equal((await early(t, 'dec-chief-of-staff-40', waits('A-8,A-9'))).code, 0);
  for (const list of ['A-9', 'A-8', 'none']) assert.equal((await early(t, 'dec-chief-of-staff-40', waits(list))).code, 1, list);
  assert.match((await early(t, 'dec-chief-of-staff-40', waits('A-9'))).out, /takes another record of the owner's words/);
  assert.equal((await early(t, 'dec-chief-of-staff-40', waits('A-9,A-8'))).code, 0, 'the same list again');
  EARLY_RECORDS['dec-chief-of-staff-44'] = ownerRec([EARLY], ['before-check']);
  assert.equal((await early(t, 'dec-chief-of-staff-44', waits('A-8'))).code, 0);
  assert.deepEqual(t.bd.show(EARLY).metadata.before_check.records, ['dec-chief-of-staff-40', 'dec-chief-of-staff-44']);
  // the earlier one does not come back to change it again
  assert.equal((await early(t, 'dec-chief-of-staff-40', waits('A-9'))).code, 1);
});

test('before check: a retired refutation lets the item go once ready is recorded again', async () => {
  const t = withRecords(setup([A8()]));
  assert.equal((await early(t, 'dec-chief-of-staff-40')).code, 0);
  const q = t.rcProbe('a local path');
  assert.equal(t.run('product-manager', ['refute', 'A-8', '--evidence', q.row.id]).code, 0);
  assert.equal(t.run('product-manager', ['retire', 'A-8', '--reason', 'the file is pasted in instead']).code, 0);
  assert.match(holds(t).holds[0].why, /was refuted/, 'not before the changed design is made ready');
  const again = await t.ready(EARLY);
  assert.equal(again.code, 0, again.out);
  assert.deepEqual(holds(t), { holds: [], cannot: null });
});

test('before check: only a fix of shipped work goes past what is above it, never an item with its own permit', () => {
  const t = setup([A8()]);
  const done = storyBead({ id: 'ex-done', status: 'closed', labels: ['story', 'state-merged'], metadata: { story_file: 'vault-0n9-4.md', story: 'vault-0n9-4', merged_pr: '1', merged_sha: 'd478aa11' } });
  const under = (id, labels, metadata) => ({ id, title: id, parent: EARLY, status: 'open', labels, metadata });
  t.bd = memBd([storyBead({ metadata: { story: 'vault-0n9-3' } }), done,
    under('ex-report', ['bug'], { fixes: 'dec-chief-of-staff-30' }), under('ex-found', ['security', 'finding'], { finding: 'ex-sec' }),
    { id: 'ex-sec', title: 'sec', status: 'open', labels: ['security', 'finding'], metadata: {} },
    storyBead({ id: 'ex-own', parent: EARLY, labels: ['story', 'bug'], metadata: { story: 'vault-0n9-3', fixes: 'ex-done', before_check: { record: 'dec-chief-of-staff-40', waits: ['A-8'] } } })]);
  for (const id of ['ex-report', 'ex-found']) assert.deepEqual(holds(t, id).holds.map((h) => h.item), [EARLY], id);
  assert.deepEqual(holds(t, 'ex-own').holds.map((h) => h.item), ['ex-own', EARLY]);
});

test('before check: a damaged register is not nothing to wait for', () => {
  const good = register(A8());
  for (const [name, text] of [['empty', ''], ['a kind nobody knows', good.replace('| external-host |', '| external host |')],
    ['a row cut off from the table', good.replace('| A-8 |', '\n| A-8 |')], ['a row without its first bar', good.replace('| A-8 |', 'A-8 |')]]) {
    const t = setup([A8()]);
    fs.writeFileSync(A.fileOf(t.root, 'vault'), text);
    assert.match(String(holds(t).cannot), /the register of vault is damaged/, name);
  }
});

test('before check: the owner\'s wait on an assumption the item does not link also lasts until ready is recorded again', async () => {
  const t = withRecords(setup([row('A-8', 'The host opens a local path', 'external-host', 'vault-0n9-4#1')]));
  assert.equal((await early(t, 'dec-chief-of-staff-40')).code, 0);
  assert.deepEqual(t.bd.show(EARLY).metadata.ready_assumptions, ['A-8']);
  const q = t.rcProbe('a local path');
  assert.equal(t.run('product-manager', ['refute', 'A-8', '--evidence', q.row.id]).code, 0);
  assert.equal(t.run('product-manager', ['retire', 'A-8', '--reason', 'the design changed']).code, 0);
  assert.match(holds(t).holds[0].why, /was refuted/);
  const again = await t.ready(EARLY);
  assert.equal(again.code, 0, again.out);
  assert.deepEqual(holds(t), { holds: [], cannot: null });
});

test('before check: the recorded merges are the commits a revert may take back', () => {
  const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'merged-'));
  const R = require('./lib/reviews.js');
  R.append(root, '7', { type: 'merged', merge_commit: 'a'.repeat(40) }, 'delivery-lead');
  R.append(root, '8', { type: 'request', head: 'b'.repeat(40) }, 'delivery-lead');
  assert.deepEqual(BC.mergedCommits(root), ['a'.repeat(40)]);
});


test('a probe row is recorded by hand: it names the machine team.json gives the recorder, or says why not (459t.80)', () => {
  const t = setup([A8()]);
  const host = 'buildbox';
  t.team.roles = [...t.team.roles.filter((r) => r.id !== 'reality-checker'), { id: 'reality-checker', host }];
  const p = observeAndAck(t);
  assert.equal(p.row.recorded_on, host);
  assert.match(p.out, new RegExp(`recorded by hand on this machine \\(${host}\\)`));
  assert.match(t.run('product-manager', ['list']).out, new RegExp(`evidence ${p.row.id}, recorded by hand on this machine \\(${host}\\); owner`));
  assert.match(t.run('product-manager', ['observe', 'A-8', '--evidence', p.row.id]).out, new RegExp(`observed \\(${p.row.id}, recorded by hand on this machine \\(${host}\\)\\)`));

  delete t.team.roles.find((r) => r.id === 'reality-checker').host;
  const q = t.rcProbe('a second look');
  assert.equal(q.row.recorded_on, undefined);
  assert.equal(q.row.no_machine, 'recorded by hand, and team.json names no host for reality-checker');
  assert.match(q.out, /no machine declared: recorded by hand, and team\.json names no host for reality-checker/);
  assert.match(t.run('product-manager', ['refute', 'A-8', '--evidence', q.row.id]).out, /refuted \(ev-\S+, no machine declared: /);
});

// 8l1.4.1.2.1.1: a probe's head that cannot be written is tried again, and the row stands on the announced one
test('a probe whose head write fails is retried and counts, and one whose bead cannot be told first is kept', () => {
  const G = require('./lib/gates.js');
  const t = setup([A8()]);
  const spike = 'ex-vault-spike-a-8';
  const { update } = t.bd;
  let refused = 0;
  const failing = (key, times) => { t.bd.update = (id, change) => {
    const held = JSON.stringify((t.bd.show(id).metadata || {})[key]);
    if (change.metadata && JSON.stringify(change.metadata[key]) !== held && refused < times) { refused++; throw new Error('database is locked'); }
    return update(id, change);
  }; };
  failing('evidence_head', 2);
  t.rcProbe('first');
  assert.equal(t.bd.show(spike).metadata.evidence_head.seq, 1);
  refused = 0;
  failing('evidence_head', Infinity);
  t.rcProbe('second');
  assert.equal(t.bd.show(spike).metadata.evidence_head.seq, 1);
  assert.equal(G.headProblem(G.readEvidenceChecked(t.root, spike), t.bd.show(spike)), null);
  refused = 0;
  failing('evidence_pending', Infinity);
  t.rcProbe('third');
  assert.equal(G.readEvidence(t.root, spike).length, 3);
  assert.equal(G.headProblem(G.readEvidenceChecked(t.root, spike), t.bd.show(spike)), null);
});

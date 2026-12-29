// scripts/andon-review.test.js — the PR 57 review findings on stop the line (R-22) and flow (R-23), each
// replayed first as a failing case: through role sessions (testing/role-harness.js) where a script decides it,
// on the library where a rule does. What a stop holds back is what the plan and the Delivery Manager's pass offer
// (h.offered); the role gate's refusal of the claim is in lib/claim-gate.test.js.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const AN = require('./lib/andon.js');
const G = require('./lib/gates.js');
const Goal = require('./lib/goal.js');
const I = require('./lib/idle.js');
const { harness, evIdOf } = require('./testing/role-harness.js');
const { makeProject, storyBead, shipped } = require('./testing/gate-fixture.js');

const ID = 'ex-vault-0n9-3';
const DM = { roleId: 'delivery-lead', instance: 'delivery-lead' };
const story = (id, over = {}) => ({ id, title: `Story ${id}`, parent: 'ex-vault-ph1', labels: ['roadmap', 'phase-1', 'story'], ...over, metadata: { surface: 'S1', area: 'collection', ...(over.metadata || {}) } });
const SECTIONS = "--cause 'The connector read only https links; plain chat hands the tool a local path.' --class 'Every tool that takes a file assumed an https link.' --countermeasure 'All file tools take both forms; a contract test feeds each a local path.' --check 'The reality check on the deployed build passed.'";

// 10-17 through role sessions: the failed run, the A3 drafted, a fix linked by the story id
function intake(extra = {}) {
  const beads = {
    [ID]: storyBead({ assignee: 'dev@pc/builder-1', metadata: { story: 'vault-0n9-3', authors: [{ actor: 'dev@pc/builder-1', role: 'builder' }] } }),
    'ex-vault-0n9-4': story('ex-vault-0n9-4'),
    'ex-vault-0n9-5': story('ex-vault-0n9-5'),
    ...extra,
  };
  const h = harness({ beads });
  let k = 0;
  h.run = (n, result, version) => {
    const f = path.join(h.root, '.delivery', 'evidence', 'artifacts', ID, `run-${++k}.txt`);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, `run ${k}: ${result}\n`);
    return h.bash('reality-checker', `${h.script('reality-check.js')} run-record ${ID} --criterion ${n} --result ${result} --artifact ${f} --observed-version ${version}`);
  };
  h.deploy = (sha, version) => {
    assert.equal(h.bash('delivery-lead', `${h.script('evidence.js')} state ${ID} deployed --sha ${sha} --version ${version}`).code, 0);
    assert.equal(h.bash('delivery-lead', `${h.script('reality-check.js')} plan ${ID}`).code, 0);
  };
  h.a3 = (inst, args) => h.bash(inst, `${h.script('a3.js')} ${args}`);
  h.fail = () => {
    h.deploy('d478aa11', 'v1.4.2');
    const ev = evIdOf(h.run(1, 'fail', 'v1.4.2').out);
    const a3 = /^(a3-[a-z0-9-]+):/.exec(h.a3('reality-checker', `new --trigger andon:${ev} --problem 'Files dropped in plain chat did not arrive: the import never saw the CSV.'`).out)[1];
    return { ev, a3 };
  };
  // the fix merged: the merged row its pull request leaves, and state-merged on the bead
  h.merged = (bead, pr) => {
    require('./lib/reviews.js').append(h.root, String(pr), { type: 'merged', head: 'f'.repeat(40), beads: [bead], at: new Date().toISOString() }, 'delivery-lead');
    h.setBead(bead, (b) => { shipped(b, 'merged'); });
  };
  return h;
}

// a failed counting row on a story in an area, and the trigger pause it raises (as reality-check.js does)
function stopIn(root, id, area, beads) {
  const bead = storyBead({ id, metadata: { area, story: id, deployed_sha: 'd478aa11' } });
  bead.metadata.evidence_head = G.appendEvidence(root, id, { type: 'row', criterion: 1, result: 'fail', by: 'reality-checker', surface: 'S1', sha: 'd478aa11', actor: 'x', at: '2026-10-17T21:04:00Z' }).head;
  beads[id] = bead;
  assert.equal(Goal.pauseOnTrigger({ root, who: DM, trigger: `andon:ev-${id}-1`, bead }).ok, true);
  return `ev-${id}-1`;
}

test('B1: once the A3 closes the lift is final: a later deploy of the story does not stop its area again', () => {
  const h = intake();
  const { a3 } = h.fail();
  // the documented story-id form of fixes: (Copilot 897)
  h.bash('delivery-lead', `bd create --id ex-fix-intake --title 'Files do not arrive in plain chat' --labels bug --metadata '{"fixes":"vault-0n9-3","area":"collection"}'`);
  assert.equal(h.offered('ex-fix-intake'), true, 'fixes: <story id> is a linked fix');
  h.merged('ex-fix-intake', 501);
  h.deploy('e5550000', 'v1.4.3');
  const pass = evIdOf(h.run(1, 'pass', 'v1.4.3').out);
  assert.equal(h.a3('delivery-lead', `close ${a3} --fix ex-fix-intake --proof ${pass} ${SECTIONS}`).code, 0);
  h.deploy('f6660000', 'v1.4.4');
  assert.equal(h.offered('ex-vault-0n9-4'), true, 'a deploy after the close is no new stop');
  assert.doesNotMatch(h.bash('delivery-lead', `${h.script('andon.js')} show`).out, /Stopped/);
});

test('I5: an area stop is not a product pause: goal.js show names the area, and the idle alarm still sees the other areas', () => {
  const root = makeProject();
  const beads = {};
  stopIn(root, 'ex-col-1', 'collection', beads);
  const beadOf = (id) => beads[id] || null;
  const p = Goal.activePause(root, { beadOf });
  assert.equal(p.paused, false, 'the team is not paused');
  assert.deepEqual(p.stops, [{ trigger: 'andon:ev-ex-col-1-1', area: 'collection' }]);
  assert.ok(Goal.showLines(root, { beadOf }).includes('work: not paused; area collection stopped (andon:ev-ex-col-1-1)'));
  const old = '2026-10-17T00:00:00Z';
  const ready = (id, area) => ({ id, status: 'open', updated_at: old, metadata: { area } });
  const now = '2026-10-18T00:00:00Z';
  assert.equal(I.idleState({ ready: [ready('ex-trade-1', 'trade')], now, pause: p }).idle, true, 'ready work elsewhere is idle');
  assert.deepEqual(I.idleState({ ready: [ready('ex-col-2', 'collection')], now, pause: p }), { idle: false, why: 'stopped' }, 'ready work only in the stopped area waits for its fix');
});

test('Copilot 904: two failures in one area: a fix linked to either is allowed; other work stays stopped', () => {
  const root = makeProject();
  const beads = {};
  const ev1 = stopIn(root, 'ex-col-1', 'collection', beads);
  stopIn(root, 'ex-col-2', 'collection', beads);
  const beadOf = (id) => beads[id] || null;
  const fix = { id: 'ex-fix-1', labels: ['bug'], metadata: { fixes: ev1, area: 'collection' } };
  assert.deepEqual(AN.claimFindings(fix, { root, beadOf, fix: { ok: true }, ci: { red: false } }).filter((f) => f.level === 'block'), []);
  const tagged = { id: 'ex-a3-work', metadata: { area: 'collection', a3: 'a3-delivery-lead-1' } };
  AN.append(root, { type: 'a3-open', trigger: `andon:${ev1}`, at: '2026-10-17T22:00:00Z' }, 'delivery-lead');
  assert.deepEqual(AN.claimFindings(tagged, { root, beadOf, ci: { red: false } }).filter((f) => f.level === 'block'), [], 'the A3 work of either failure');
  assert.match(AN.claimFindings(story('ex-col-3'), { root, beadOf, ci: { red: false } })[0].detail, /area collection is stopped/);
});

test('I3 I4: an A3 closes only on substance: real sections, linked and merged fixes, a pass on a later deploy of the current wording', () => {
  const h = intake({ 'ex-other': story('ex-other', { labels: ['bug'], metadata: { area: 'trade' } }) });
  const { ev, a3 } = h.fail();
  const close = (fix, proof, sections = SECTIONS) => h.a3('delivery-lead', `close ${a3} ${fix.map((x) => `--fix ${x}`).join(' ')} --proof ${proof} ${sections}`).out;
  // a re-run on the build that failed is no proof: nothing was fixed
  const rerun = evIdOf(h.run(1, 'pass', 'v1.4.2').out);
  h.bash('delivery-lead', `bd create --id ex-fix-intake --title 'Files do not arrive' --labels bug --metadata '{"fixes":"${ev}","area":"collection"}'`);
  h.merged('ex-fix-intake', 501);
  assert.match(close(['ex-fix-intake'], rerun), /ran on d478aa11, the build that failed, with the same step for criterion 1: deploy the fix, then check it again/);
  h.deploy('e5550000', 'v1.4.3');
  const pass = evIdOf(h.run(1, 'pass', 'v1.4.3').out);
  assert.match(close(['ex-fix-intake'], pass, "--cause 'TBD' --class 'Every tool that takes a file assumed an https link.' --countermeasure 'n/a' --check 'The reality check on the deploy of the fix passed for criterion 1.'"), /Root cause, Fix across the class are placeholders or under 8 words/);
  assert.match(close(['ex-nothing'], pass), /no bead ex-nothing/, 'the fix beads exist');
  assert.match(close(['ex-other'], pass), /ex-other is not linked to this failure \(fixes: ev-ex-vault-0n9-3-1, ex-vault-0n9-3 or vault-0n9-3, or a3: a3-reality-checker-1\)/);
  h.bash('delivery-lead', `bd create --id ex-fix-2 --title 'Second fix' --labels bug --metadata '{"fixes":"${ev}","area":"collection"}'`);
  assert.match(close(['ex-fix-intake', 'ex-fix-2'], pass), /ex-fix-2 is not merged yet/);
  // a deploy after the pass: the proof must be on what is deployed now
  h.deploy('f6660000', 'v1.4.4');
  assert.match(close(['ex-fix-intake'], pass), /is on e5550000, not the deployed f6660000/);
  const pass2 = evIdOf(h.run(1, 'pass', 'v1.4.4').out);
  // Copilot 825: a pass on an earlier wording of the criterion does not prove the current one
  const file = path.join(h.root, '.delivery', 'stories', 'vault-0n9-3.md');
  const text = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, text.replace('sees the import summary with the card count', 'sees the import summary with the card and set count'));
  assert.match(close(['ex-fix-intake'], pass2), /checked another wording of criterion 1/);
  fs.writeFileSync(file, text);
  assert.equal(h.a3('delivery-lead', `close ${a3} --fix ex-fix-intake --proof ${pass2} ${SECTIONS}`).code, 0);
});

test('I3: a ci:main A3 closes on a green run of main newer than the red one, read through gh', () => {
  const run = (n, conclusion, day) => ({ databaseId: n, workflowName: 'ci', event: 'push', status: 'completed', conclusion, headSha: `c${n}aa000`, createdAt: `2026-10-${day}T02:00:00Z`, updatedAt: `2026-10-${day}T02:20:00Z`, url: `u/${n}`, headBranch: 'main' });
  const h = harness({ beads: { 'ex-fix': { id: 'ex-fix', title: 'fix', labels: ['bug'] } }, runs: [run(1, 'success', '08'), run(2, 'failure', '09')] });
  const a3 = /^(a3-[a-z0-9-]+):/.exec(h.bash('delivery-lead', `${h.script('a3.js')} new --trigger ci:main`).out)[1];
  h.bash('delivery-lead', `bd update ex-fix --metadata '{"a3":"${a3}","merged_pr":"9","merged_sha":"c900aa00"}' --add-label state-merged`);
  const sections = "--problem 'The ci workflow fails on every push to main since yesterday.' --evidence 'Run 2 of the ci workflow failed on main at c2aa000.' --expected 'Every push to main finishes the ci workflow green.' " + SECTIONS;
  const close = (proof) => h.bash('delivery-lead', `${h.script('a3.js')} close ${a3} --fix ex-fix --proof '${proof}' ${sections}`).out;
  assert.match(close('1'), /ci is still red on main: every required workflow must be green again/);
  h.setRuns([run(1, 'success', '08'), run(2, 'failure', '09'), run(3, 'success', '10')]);
  assert.match(close('trust me'), /trust me is not a green CI run on main after the red run: name its run id \(gh run list -R example\/example --branch main\)/);
  assert.match(close('1'), /1 is not a green CI run on main after the red run/, 'an older green run proves nothing');
  assert.match(close('3'), /closed/);
});

test('I3: a flaky A3 is proved by another green run of the test, not the runs that were recorded', () => {
  const root = makeProject();
  const andon = require('./andon.js');
  const a3 = require('./a3.js');
  const mem = { 'ex-fix': shipped({ id: 'ex-fix', labels: ['bug'] }, 'merged') };
  const bd = { show: (id) => mem[id] || null, list: () => [] };
  andon.main(['flaky', 'import.spec', '--sha', 'c195aa00', '--fail-run', '201', '--pass-run', '202', '--area', 'collection'], { who: { root, ...DM }, bd });
  const id = a3.main(['new', '--trigger', 'flaky:import.spec'], { who: { root, ...DM }, bd }).a3;
  mem['ex-fix'].metadata.a3 = id;
  const close = (proof, more = []) => a3.main(['close', id, ...more, '--fix', 'ex-fix', '--proof', proof, '--problem', 'The import test fails at random on the same code in CI.', '--expected', 'The import test passes on every run of the same code.', '--cause', 'Two tests share one temporary folder and race to delete it.', '--class', 'Tests that share fixed paths on disk with other tests.', '--countermeasure', 'Every test gets its own temporary folder, made and removed by it.', '--check', 'Fifty runs of the whole suite passed on the fix, none failed.'], { who: { root, ...DM }, bd }).out;
  assert.match(close('202'), /202 is one of the runs recorded for the flaky test: name a later green run of import\.spec/);
  assert.match(close('run 240, 50 of 50 green', ['--commit', 'c195aa00']), /--commit answers a failed check; flaky:import\.spec closes on its fix bead and a green run/);
  assert.match(close('run 240, 50 of 50 green'), /closed/);
});

test('Copilot 816: two sessions opening an A3 for one failure at once make exactly one', () => {
  const h = intake();
  h.deploy('d478aa11', 'v1.4.2');
  const ev = evIdOf(h.run(1, 'fail', 'v1.4.2').out);
  const { startInSession } = require('./testing/fake-procs.js');
  const env = (inst) => ({ ...process.env, DELIVERY_ROLE: inst, DELIVERY_ROLE_DIR: h.roleDir(inst), TYPESAFE_API_KEY: 'fake', DELIVERY_JUDGE_ENDPOINT: 'http://127.0.0.1:9' });
  // each a command of its own role session (a stand-in Claude Code process in its folder)
  const go = (inst) => new Promise((resolve) => { const p = startInSession(h.roleDir(inst), 'node', [path.join(__dirname, 'a3.js'), 'new', '--trigger', `andon:${ev}`], { env: env(inst) }); p.on('close', resolve); });
  return Promise.all([go('delivery-lead'), go('reality-checker'), go('product-manager')]).then(() => {
    assert.equal(AN.a3s(h.root).filter((x) => x.trigger === `andon:${ev}`).length, 1);
  });
});

// a completed run on main: workflow, event, conclusion, created and finished times
const run = (n, wf, conclusion, created, { event = 'push', sha = `c${n}aa000`, done } = {}) => ({ databaseId: n, workflowName: wf, event, status: 'completed', conclusion, headSha: sha, createdAt: created, updatedAt: done || created, url: `u/${n}`, headBranch: 'main' });
const ciOf = (root, runs, team = { product_github: 'example/example' }) => AN.ciState(root, { team, gh: () => ({ runs }) });

test('I2: only the required workflows count: a stale manual release or a scheduled job does not stop the product', () => {
  const root = makeProject();
  const runs = [run(1, 'release', 'failure', '2026-09-01T00:00:00Z', { event: 'workflow_dispatch' }), run(2, 'stale', 'failure', '2026-10-09T00:00:00Z', { event: 'schedule' }),
    run(3, 'ci', 'success', '2026-10-10T00:00:00Z', { sha: 'head1' }), run(4, 'lint', 'success', '2026-10-10T00:01:00Z', { sha: 'head1' })];
  assert.equal(ciOf(root, runs).red, false, 'by default: the push workflows on the newest main sha');
  assert.equal(ciOf(root, [...runs, run(5, 'lint', 'failure', '2026-10-10T00:05:00Z', { sha: 'head1' })]).red, true);
  // the team names its required workflows: a scheduled nightly then counts
  const team = { product_github: 'example/example', required_workflows: ['ci', 'stale'] };
  assert.deepEqual([ciOf(root, runs, team).red, ciOf(root, runs, team).workflows], [true, ['stale']]);
});

test('Copilot 837 848: a cancelled retry keeps main red; a run that finishes red after a green one is the latest verdict', () => {
  const root = makeProject();
  const red = run(1, 'ci', 'failure', '2026-10-09T00:00:00Z');
  assert.equal(ciOf(root, [red, run(2, 'ci', 'cancelled', '2026-10-09T01:00:00Z')]).red, true, 'cancelled is no recovery');
  const green = run(3, 'ci', 'success', '2026-10-09T01:00:00Z', { done: '2026-10-09T01:10:00Z' });
  assert.equal(ciOf(root, [red, green]).red, false);
  // started before the green run, failed after it
  const late = run(4, 'ci', 'failure', '2026-10-09T00:30:00Z', { done: '2026-10-09T02:00:00Z' });
  assert.deepEqual([ciOf(root, [red, green, late]).red, ciOf(root, [red, green, late]).since], [true, '2026-10-09T02:00:00Z']);
});

test('M4: a red main names the repository and branch it read, and nothing but its fixes is offered', () => {
  const h = harness({ beads: { 'ex-a': story('ex-a') }, runs: [run(1, 'ci', 'failure', '2026-10-09T00:00:00Z')] });
  assert.equal(h.offered('ex-a'), false);
  assert.match(h.bash('delivery-lead', `${h.script('andon.js')} show`).out, /Stopped: CI on example\/example main red since 2026-10-09T00:00:00Z/);
});

test('I1: a flaky test only warns until the Delivery Manager confirms it, its area is named and no A3 is opened in 24 h', () => {
  const root = makeProject();
  const h = harness({ root, beads: { 'ex-a': story('ex-a'), 'ex-b': story('ex-b'), 'ex-c': story('ex-c') } });
  const andon = require('./andon.js');
  const ago = new Date(Date.now() - 25 * 3600e3).toISOString();
  const rec = andon.main(['flaky', 'search.spec', '--sha', 'c195aa00', '--fail-run', '1', '--pass-run', '2', '--area', 'collection'], { who: { root, roleId: 'builder', instance: 'builder-2' }, now: ago });
  assert.match(rec.out, /unconfirmed until the Delivery Manager confirms it \(andon\.js flaky confirm search\.spec\)/);
  assert.equal(h.offered('ex-a'), true, 'a builder\'s record alone never stops an area');
  assert.match(h.bash('builder-1', `${h.script('andon.js')} flaky confirm search.spec`).out, /the Delivery Manager's to do/);
  assert.equal(h.bash('delivery-lead', `${h.script('andon.js')} flaky confirm search.spec`).code, 0);
  assert.equal(h.offered('ex-b'), false);
  h.bash('delivery-lead', `${h.script('a3.js')} new --trigger flaky:search.spec`);
  assert.equal(h.offered('ex-b'), true, 'an A3 opened (late) lifts the stop; the warning stays until it closes');
  // with no area named, never a product-wide stop
  andon.main(['flaky', 'all.spec', '--sha', 'c195aa00', '--fail-run', '3', '--pass-run', '4'], { who: { root, ...DM }, now: ago });
  assert.equal(h.offered('ex-c'), true);
});

// two fixes merged on one symptom: the merged rows and beads fixChain reads
function chainKit() {
  const root = makeProject();
  const R = require('./lib/reviews.js');
  const mem = new Map();
  const bd = { show: (id) => mem.get(id) || null, create: ({ id, labels, metadata }) => { mem.set(id, { id, labels, metadata, status: 'open' }); return id; } };
  const merge = (n, at, labels, meta) => { mem.set(`ex-${n}`, { id: `ex-${n}`, labels, metadata: meta }); R.append(root, String(n), { type: 'merged', beads: [`ex-${n}`], at }, 'delivery-lead'); return AN.fixChain(root, { pr: n, bd, now: at, who: DM }); };
  return { root, mem, bd, merge };
}

test('Copilot 888 and M2: only the acknowledgement answers a spike, merges before it never pair again, and finding fixes count', () => {
  const k = chainKit();
  const desk = (n, at) => k.merge(n, at, ['bug'], { fixes: 'ex-desk' });
  desk(1, '2026-10-10T00:00:00Z');
  assert.equal(desk(2, '2026-10-10T05:00:00Z').length, 1);
  const chain = AN.chains(k.root, { beadOf: k.bd.show })[0];
  k.mem.get(chain.spike).status = 'closed';
  assert.equal(AN.chains(k.root, { beadOf: k.bd.show })[0].acked, false, 'a spike closed without the acknowledgement is no answer');
  desk(3, '2026-10-10T06:00:00Z');
  AN.append(k.root, { type: 'ack', target: chain.id, reason: 'the loader raced the window', at: '2026-10-10T07:00:00Z' }, 'delivery-lead');
  assert.deepEqual(desk(4, '2026-10-10T08:00:00Z'), [], 'PR 3 merged before the answer does not pair with PR 4');
  assert.deepEqual(AN.fixChain(k.root, { pr: 3, bd: k.bd, now: '2026-10-10T09:00:00Z', who: DM }), [], 'nor does re-running merged for PR 3');
  assert.equal(desk(5, '2026-10-10T09:00:00Z').length, 1, 'two fixes after the answer are a new chain');
  // security fixes on one review finding
  const f = (n, at) => k.merge(n, at, ['security', 'finding'], { finding: '.delivery/reviews/sec.md#F1' });
  f(11, '2026-10-12T00:00:00Z');
  assert.match(f(12, '2026-10-12T01:00:00Z').join('\n'), /\.delivery\/reviews\/sec\.md#F1 was fixed in PRs 11, 12 within 48 h/);
  assert.match(f(13, '2026-10-12T02:00:00Z').join(''), /^$/);
  k.mem.set('ex-14', { id: 'ex-14', labels: ['finding'], metadata: { finding: '.delivery/reviews/sec.md#F1' } });
  assert.deepEqual(AN.symptomsOf(k.root, k.mem.get('ex-14')), ['fixes .delivery/reviews/sec.md#F1'], 'a finding bead counts too');
});

test('M3: the plain line names the area or says unassigned, never an id; the flaky line says which area waits', () => {
  const s = { stops: [{ area: 'ex-vault-ph1', areaName: null, title: 'Import', what: null, stage: 'the cause is being looked into' }], ci: { red: false }, flaky: [{ test: 'a.spec', area: 'collection', overdue: false }], chains: [] };
  assert.deepEqual(AN.plainLines(s), ['An unassigned area is stopped until we fix why "Import" failed on the customer\'s app; the cause is being looked into.', 'A test that passes and fails on the same code is being looked into (collection).']);
});

test('red main stops until every required workflow is green, whatever the A3; a ci:main close needs each red one green again', () => {
  const runs = [run(1, 'ci', 'failure', '2026-10-09T00:00:00Z', { sha: 'h1' }), run(2, 'lint', 'failure', '2026-10-09T00:01:00Z', { sha: 'h1' })];
  const h = harness({ beads: { 'ex-a': story('ex-a'), 'ex-fix': shipped({ id: 'ex-fix', title: 'fix', labels: ['bug'] }, 'merged') }, runs });
  const a3 = /^(a3-[a-z0-9-]+):/.exec(h.bash('delivery-lead', `${h.script('a3.js')} new --trigger ci:main`).out)[1];
  h.bash('delivery-lead', `bd update ex-fix --metadata '{"a3":"${a3}","merged_pr":"9","merged_sha":"c900aa00"}'`);
  const sections = "--problem 'The ci and lint workflows both fail on every push to main.' --evidence 'Runs 1 and 2 failed on main at sha h1 this morning.' --expected 'Every required workflow on main finishes green on each push.' " + SECTIONS;
  const close = (proof) => h.bash('delivery-lead', `${h.script('a3.js')} close ${a3} --fix ex-fix --proof ${proof} ${sections}`).out;
  h.setRuns([...runs, run(3, 'lint', 'success', '2026-10-09T02:00:00Z', { sha: 'h2' }), run(4, 'ci', 'failure', '2026-10-09T02:01:00Z', { sha: 'h2' })]);
  assert.match(close(3), /ci is still red on main: every required workflow must be green again before the A3 closes/);
  // an A3 closed by other means does not lift a red main either
  AN.append(h.root, { type: 'a3-close', a3, fixes: ['ex-fix'], proof: '3', at: new Date().toISOString() }, 'delivery-lead');
  assert.equal(h.offered('ex-a'), false);
  h.setRuns([...runs, run(3, 'lint', 'success', '2026-10-09T02:00:00Z', { sha: 'h2' }), run(5, 'ci', 'success', '2026-10-09T03:00:00Z', { sha: 'h3' })]);
  assert.equal(h.offered('ex-a'), true, 'green on every required workflow lifts it');
});

test('without gh: a ci row per workflow; main stays red while any recorded workflow is red, and the A3 closes only after each is green', () => {
  const h = harness({ beads: { 'ex-a': story('ex-a'), 'ex-fix': shipped({ id: 'ex-fix', title: 'fix', labels: ['bug'] }, 'merged') } });
  const ci = (args) => h.bash('delivery-lead', `${h.script('andon.js')} ci ${args}`);
  ci('red --sha c1aa0000 --run 1 --workflow ci');
  ci('red --sha c1aa0000 --run 2 --workflow lint');
  const a3 = /^(a3-[a-z0-9-]+):/.exec(h.bash('delivery-lead', `${h.script('a3.js')} new --trigger ci:main`).out)[1];
  h.bash('delivery-lead', `bd update ex-fix --metadata '{"a3":"${a3}","merged_pr":"9","merged_sha":"c900aa00"}'`);
  const lint = /^(an-[a-z0-9-]+):/.exec(ci('green --sha c2aa0000 --run 3 --workflow lint').out)[1];
  assert.equal(h.offered('ex-a'), false);
  const sections = "--problem 'The ci and lint workflows both fail on every push to main.' --evidence 'Runs 1 and 2 failed on main at sha c1aa0000 this morning.' --expected 'Every required workflow on main finishes green on each push.' " + SECTIONS;
  assert.match(h.bash('delivery-lead', `${h.script('a3.js')} close ${a3} --fix ex-fix --proof ${lint} ${sections}`).out, /ci is still red on main/);
  const green = /^(an-[a-z0-9-]+):/.exec(ci('green --sha c3aa0000 --run 4 --workflow ci').out)[1];
  assert.equal(h.offered('ex-a'), true);
  assert.equal(h.bash('delivery-lead', `${h.script('a3.js')} close ${a3} --fix ex-fix --proof ${green} ${sections}`).code, 0);
});

test('an A3 section needs at least 8 words, not single letters', () => {
  const t = (body) => AN.weakSections(`## Root cause\n${body}\n`);
  assert.deepEqual(t('The connector read only https links today.'), ['Root cause'], 'seven words');
  assert.deepEqual(t('a b c d e f g h i j'), ['Root cause'], 'single letters');
  assert.deepEqual(t('The connector read only https links, never a local path.'), []);
});

test('without gh: the proof row is green for its own workflow; another workflow red again later does not void it once all are green', () => {
  const h = harness({ beads: { 'ex-fix': shipped({ id: 'ex-fix', title: 'fix', labels: ['bug'] }, 'merged') } });
  const ci = (args) => /^(an-[a-z0-9-]+):/.exec(h.bash('delivery-lead', `${h.script('andon.js')} ci ${args}`).out)[1];
  ci('red --sha c1aa0000 --run 1 --workflow ci');
  ci('red --sha c1aa0000 --run 2 --workflow lint');
  const lint = ci('green --sha c2aa0000 --run 3 --workflow lint');
  ci('red --sha c2aa0000 --run 4 --workflow ci');
  ci('green --sha c3aa0000 --run 5 --workflow ci');
  const a3 = /^(a3-[a-z0-9-]+):/.exec(h.bash('delivery-lead', `${h.script('a3.js')} new --trigger ci:main`).out)[1];
  h.bash('delivery-lead', `bd update ex-fix --metadata '{"a3":"${a3}","merged_pr":"9","merged_sha":"c900aa00"}'`);
  const sections = "--problem 'The ci and lint workflows both fail on every push to main.' --evidence 'Runs 1 and 2 failed on main at sha c1aa0000 this morning.' --expected 'Every required workflow on main finishes green on each push.' " + SECTIONS;
  assert.equal(h.bash('delivery-lead', `${h.script('a3.js')} close ${a3} --fix ex-fix --proof ${lint} ${sections}`).code, 0);
});

test('Copilot round 2: the singular pause_trigger is an area stop too; default CI verdicts are push runs only; overdue flaky lines say stop only when they do', () => {
  const root = makeProject();
  const beads = {};
  stopIn(root, 'ex-col-1', 'collection', beads);
  const g = JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'goal.json'), 'utf8'));
  g.fields.pause_trigger = g.fields.pause_triggers[0];
  delete g.fields.pause_triggers;
  fs.writeFileSync(path.join(root, '.delivery', 'goal.json'), JSON.stringify(g));
  assert.equal(AN.areaStops(root, { beadOf: (id) => beads[id] }).length, 1);
  const runs = [run(1, 'ci', 'failure', '2026-10-09T00:00:00Z', { sha: 'h1' }), run(2, 'ci', 'success', '2026-10-09T01:00:00Z', { sha: 'h1', event: 'workflow_dispatch' })];
  assert.equal(ciOf(root, runs).red, true, 'a manual success does not clear a failed push');
  assert.equal(ciOf(root, [run(3, 'ci', 'success', '2026-10-09T00:00:00Z', { sha: 'h1' }), run(4, 'ci', 'failure', '2026-10-09T01:00:00Z', { sha: 'h1', event: 'workflow_dispatch' })]).red, false, 'nor does a manual failure stop the product');
  const { renderStatus: rs } = require('./team-status.js');
  const flaky = { test: 'a.spec', sha: 'c1', due: '2026-10-09T00:00:00Z', overdue: true, area: null, confirmed: false, a3Opened: false };
  const text = rs({ rows: [], drift: { missing: [], extra: [], wrong_model: [], stale: [] }, andon: { stops: [], ci: { red: false }, flaky: [flaky], a3s: [], chains: [], flow: {} } }, null);
  assert.doesNotMatch(text, /the plan holds new work there/);
});

test('Copilot round 2: the A3 proof is refused while the evidence file disagrees with its recorded head; ci proof uses completion times', () => {
  const h = intake();
  const { ev, a3 } = h.fail();
  h.bash('delivery-lead', `bd create --id ex-fix-intake --title 'Files do not arrive' --labels bug --metadata '{"fixes":"${ev}","area":"collection"}'`);
  h.merged('ex-fix-intake', 501);
  h.deploy('e5550000', 'v1.4.3');
  const pass = evIdOf(h.run(1, 'pass', 'v1.4.3').out);
  h.setBead(ID, (b) => { b.metadata.evidence_head = { seq: 1, hash: 'x' }; });
  assert.match(h.a3('delivery-lead', `close ${a3} --fix ex-fix-intake --proof ${pass} ${SECTIONS}`).out, /evidence of ex-vault-0n9-3 does not match what evidence\.js wrote/);
  // a green run that finished before the red one finished proves nothing
  const runs = [run(1, 'ci', 'failure', '2026-10-09T09:00:00Z', { done: '2026-10-09T12:00:00Z' }), run(2, 'ci', 'success', '2026-10-09T10:00:00Z', { done: '2026-10-09T11:00:00Z' }), run(3, 'ci', 'success', '2026-10-09T13:00:00Z')];
  const h2 = harness({ beads: { 'ex-fix': shipped({ id: 'ex-fix', title: 'fix', labels: ['bug'] }, 'merged') }, runs });
  const id = /^(a3-[a-z0-9-]+):/.exec(h2.bash('delivery-lead', `${h2.script('a3.js')} new --trigger ci:main`).out)[1];
  h2.bash('delivery-lead', `bd update ex-fix --metadata '{"a3":"${id}","merged_pr":"9","merged_sha":"c900aa00"}'`);
  const sections = "--problem 'The ci workflow fails on every push to main since yesterday.' --evidence 'Run 1 of the ci workflow failed on main this morning.' --expected 'Every push to main finishes the ci workflow green.' " + SECTIONS;
  assert.match(h2.bash('delivery-lead', `${h2.script('a3.js')} close ${id} --fix ex-fix --proof 2 ${sections}`).out, /2 is not a green CI run on main after the red run/);
});

test('Copilot round 2: the Reality Checker, Progress Observer and Staffing may record a flaky test', () => {
  const h = harness({ beads: {} });
  for (const inst of ['reality-checker', 'progress-observer', 'staffing']) {
    const r = h.bash(inst, `${h.script('andon.js')} flaky t-${inst}.spec --sha c195aa00 --fail-run 1 --pass-run 2 --area collection`);
    assert.equal(r.deny, null, inst);
    assert.match(r.out, /unconfirmed until the Delivery Manager confirms it/, inst);
  }
});

// a3-reality-checker-28: the check script was at fault, not the product. Its fix is the failed criterion's
// step refined and the guard bead merged; the pass that proves it can only be on the same build. A pass
// on that build with the step as it was, or after a refine of another criterion only, is still refused.
test('an A3 caused by the check script closes on the merged guard and a pass on the same build after a refine', () => {
  const failed = () => {
    const h = intake();
    const { a3 } = h.fail();
    h.bash('delivery-lead', `bd create --id ex-guard --title 'Refine warns on a chained exit' --labels bug --metadata '{"a3":"${a3}"}'`);
    h.merged('ex-guard', 601);
    h.close = (proof) => h.a3('delivery-lead', `close ${a3} --fix ex-guard --proof ${proof} ${SECTIONS}`);
    h.refine = (n, args) => { const r = h.bash('delivery-lead', `${h.script('reality-check.js')} refine ${ID} --criterion ${n} --step 1 ${args}`); assert.equal(r.code, 0, r.out); };
    h.pass = () => { const out = h.run(1, 'pass', 'v1.4.2').out; const ev = evIdOf(out); assert.ok(ev, out); return ev; };
    return { h, a3 };
  };
  const route = /the build that failed, with the same step for criterion 1: deploy the fix, then check it again \(or, when the check script was at fault, refine criterion 1 with reality-check\.js refine ex-vault-0n9-3 and check it again on this build\)/;
  // the step as it was: nothing was fixed
  const as = failed().h;
  const refused = as.close(as.pass());
  assert.notEqual(refused.code, 0);
  assert.match(refused.out, route);
  // the pass rule reworded, or a step with no command added: a merged fix does not make that a refine
  for (const edit of ["--pass-rule 'pass when the reply names a count'", "--add-step --action 'Look at the reply' --expect 'It names a count'"]) {
    const t = failed().h;
    const r = t.bash('delivery-lead', `${t.script('reality-check.js')} refine ${ID} --criterion 1 ${edit}`);
    assert.equal(r.code, 0, r.out);
    const kept = t.close(t.pass());
    assert.notEqual(kept.code, 0, `${edit}: ${kept.out}`);
    assert.match(kept.out, route, edit);
  }
  // only the prose of the failed criterion's step reworded: nothing that runs changed (rv-300-5)
  const prose = failed().h;
  prose.refine(1, "--action 'Drop the CSV in plain chat and read the reply' --expect 'The reply names the card count of the dropped file'");
  const reworded = prose.close(prose.pass());
  assert.notEqual(reworded.code, 0, reworded.out);
  assert.match(reworded.out, route);
  // another criterion's command refined between the fail and the pass: still the same step for the failed one
  const other = failed().h;
  other.refine(2, "--command 'node check-skipped.js' --match 'SKIPPED-OK'");
  const still = other.close(other.pass());
  assert.notEqual(still.code, 0, still.out);
  assert.match(still.out, route);
  // the failed criterion's own step refined, then checked again on the same build: the A3 closes
  const { h, a3 } = failed();
  h.refine(1, "--command 'node check-import.js' --match 'IMPORT-OK'");
  const pass = h.pass();
  const done = h.close(pass);
  assert.equal(done.code, 0, done.out);
  assert.match(done.out, new RegExp(`${a3}: closed .*fixes ex-guard, proved by ${pass}`));
});

// rows recorded before run-record stamped the step (a3-reality-checker-28's own) are read from their
// captures, which name the command run and are pinned by the row's sha256; a pass needs a time after the fail
test('a same-build pass reads the step from the stamp, or from pinned captures, and needs a later time', () => {
  const root = require('./testing/gate-fixture.js').makeProject();
  const A3 = require('./a3.js');
  const crypto = require('crypto');
  const cap = (name, command, n = 2, tail = 'match (literal): M\n') => {
    const rel = `artifacts/ex-b/${name}.txt`;
    const file = path.join(root, '.delivery', 'evidence', rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `$ ${command}\nsha: 05332eb8\nrepo: r\nat: x\ncriterion: ${n} step 1\n${tail}`);
    return { path: rel, sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16) };
  };
  const row = (id, at, extra) => ({ id, criterion: 2, sha: '05332eb8', at, ...extra });
  const fail = row('ev-b-2', '2026-12-18T14:59:25.674Z', { capture: cap('f', 'A=$(S) && R=$(node "$X/scripts/start.js" --migrate) && B=$(S) && echo M') });
  const pass = row('ev-b-6', '2026-12-18T15:03:09.551Z', { capture: cap('p', 'A=$(S) && R=$(node "$X/scripts/start.js" --migrate) && B=$(S) && if [ "$A" = "$B" ]; then echo M; fi') });
  assert.deepEqual(A3.stepChange(root, fail, pass), { changed: true, from: 'capture' });
  assert.equal(A3.sameBuildProblem(root, fail, pass, 'ex-b'), null);
  const same = row('ev-b-7', '2026-12-18T15:10:00Z', { capture: cap('s', 'A=$(S) && R=$(node "$X/scripts/start.js" --migrate) && B=$(S) && echo M') });
  assert.match(A3.sameBuildProblem(root, fail, same, 'ex-b'), /with the same step for criterion 2/);
  // only what was looked for was corrected: the capture's match line says so; what the command printed does not
  const run = 'A=$(S) && R=$(node "$X/scripts/start.js" --migrate) && B=$(S) && echo M';
  const looked = (name, tail) => row(`ev-b-${name}`, '2026-12-18T15:10:30Z', { capture: cap(name, run, 2, tail) });
  assert.deepEqual(A3.stepChange(root, fail, looked('m', 'match (literal): N\nas role: no\n')), { changed: true, from: 'capture' });
  assert.equal(A3.sameBuildProblem(root, fail, looked('n', 'match (literal): N\nas role: no\n'), 'ex-b'), null);
  for (const tail of ['match (literal): M\nas role: no\nresult: pass\n', 'match (literal): M\nas role: builder-2\n\n--- stdout ---\nmatch (literal): N\n']) {
    assert.match(A3.sameBuildProblem(root, fail, looked(`k${tail.length}`, tail), 'ex-b'), /with the same step for criterion 2/, tail);
  }
  // the line's older forms name the same match, and no mode to differ in
  for (const tail of ['match: /M/\nresult: fail (x)\n', 'match (stored before modes, text or pattern): M\nas role: no\n']) {
    assert.match(A3.sameBuildProblem(root, fail, looked(`o${tail.length}`, tail), 'ex-b'), /with the same step for criterion 2/, tail);
  }
  assert.equal(A3.stepChange(root, fail, looked('r', 'match (regex): /M/\nas role: no\n')).changed, true, 'the mode corrected');
  assert.equal(A3.stepChange(root, fail, looked('z', 'match: none\nas role: no\n')).changed, true, 'the match dropped');
  // a line the command printed is not the header's: with none in the header there is no match
  assert.equal(A3.stepChange(root, fail, looked('y', 'as role: no\n\n--- stdout ---\nmatch (literal): M\n')).changed, true);
  // a capture changed since its row was written, or one for another criterion, is not read
  fs.appendFileSync(path.join(root, '.delivery', 'evidence', pass.capture.path), 'edited\n');
  assert.match(A3.sameBuildProblem(root, fail, pass, 'ex-b'), /does not match the sha256 its row recorded/);
  const elsewhere = row('ev-b-8', '2026-12-18T15:11:00Z', { capture: cap('o', 'node x.js', 3) });
  assert.match(A3.sameBuildProblem(root, fail, elsewhere, 'ex-b'), /does not name the command it ran for criterion 2/);
  // a step_hash also moves for a pass rule or an added step, so it decides nothing: a row without
  // run_steps is read from its capture
  assert.deepEqual(A3.stepChange(root, { ...fail, step_hash: 'aaa' }, { ...same, step_hash: 'bbb' }), { changed: false, from: 'capture' });
  assert.match(A3.sameBuildProblem(root, fail, { id: 'ev-b-9', criterion: 2, sha: '05332eb8', at: '2026-12-18T15:12:00Z' }, 'ex-b'), /has no step stamp and no capture/);
  // only what runs counts: the command with its whitespace read as one space, never the prose
  const RC = require('./reality-check.js');
  const g = (cmd, extra = {}) => ({ steps: [{ n: 1, command: cmd, match: 'M', match_mode: 'literal', action: 'Run it', expect: 'It says M', ...extra }] });
  assert.equal(RC.stepHash(g('node  x.js   --a')), RC.stepHash(g(' node x.js --a ')), 'whitespace');
  assert.equal(RC.stepHash(g('node x.js')), RC.stepHash(g('node x.js', { action: 'Other words', expect: 'Other words' })), 'prose');
  for (const change of [{ command: 'node y.js' }, { match: 'N' }, { match_mode: 'regex' }, { as_role: true }]) assert.notEqual(RC.stepHash(g('node x.js')), RC.stepHash(g('node x.js', change)), JSON.stringify(change));
  assert.notEqual(RC.stepHash({ ...g('node x.js'), pass_rule: 'all' }), RC.stepHash(g('node x.js')), 'pass rule');
  assert.equal(A3.sameBuildProblem(root, fail, row('ev-b-11', '2026-12-18T15:20:00Z', { capture: cap('w', 'A=$(S)  &&  R=$(node "$X/scripts/start.js" --migrate) && B=$(S) &&   echo M') }), 'ex-b').includes('with the same step'), true, 'a capture differing in whitespace only');
  // only a change in what a step both rows have runs or matches counts
  const steps = (...list) => RC.runSteps({ steps: list.map(([n, command, extra]) => ({ n, command, match: 'M', match_mode: 'literal', ...extra })) });
  const ran = (run_steps) => A3.stepChange(root, { ...fail, run_steps: steps([1, 'node x.js'], [2, null]) }, { ...same, run_steps });
  for (const change of [{ match: 'N' }, { match_mode: 'regex' }, { as_role: true }]) assert.deepEqual(ran(steps([1, 'node x.js', change], [2, null])), { changed: true, from: 'run_steps' }, JSON.stringify(change));
  assert.equal(ran(steps([1, 'node y.js'], [2, null])).changed, true, 'another command');
  assert.equal(ran(steps([1, 'node x.js'], [2, 'node y.js'])).changed, true, 'an existing step given a command');
  assert.equal(ran(steps([1, 'node  x.js'], [2, null, { match: 'N' }])).changed, false, 'nothing run changed');
  assert.equal(ran(steps([1, null], [2, null])).changed, false, 'the command dropped');
  assert.equal(ran(steps([1, 'node x.js'], [2, null], [3, 'node z.js'])).changed, false, 'a step added');
  // captures of two different steps do not show that one of them changed
  const second = { path: cap('t', 'node z.js').path };
  fs.writeFileSync(path.join(root, '.delivery', 'evidence', second.path), '$ node z.js\nsha: 05332eb8\ncriterion: 2 step 2\n');
  second.sha256 = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, '.delivery', 'evidence', second.path))).digest('hex').slice(0, 16);
  assert.equal(A3.stepChange(root, fail, row('ev-b-12', '2026-12-18T15:30:00Z', { capture: second })).changed, false);
  // a capture path outside the evidence artifacts is not read, however it is written
  fs.writeFileSync(path.join(root, 'outside.txt'), fs.readFileSync(path.join(root, '.delivery', 'evidence', pass.capture.path.replace('p.txt', 'o.txt'))));
  for (const p of ['../../outside.txt', path.join(root, 'outside.txt'), 'ex-b.ndjson']) {
    assert.match(A3.sameBuildProblem(root, fail, { ...elsewhere, criterion: 2, capture: { path: p, sha256: '0' } }, 'ex-b'), /is not a file under \.delivery\/evidence\/artifacts/, p);
  }
  // times are dates: a pass without one, or not after the fail, proves nothing
  const fresh = row('ev-b-10', undefined, { capture: cap('n', 'node y.js') });
  assert.match(A3.sameBuildProblem(root, fail, fresh, 'ex-b'), /has no time after the failed row ev-b-2/);
  assert.match(A3.sameBuildProblem(root, fail, { ...fresh, at: '2026-12-18T14:59:25.674+00:00' }, 'ex-b'), /has no time after the failed row/);
  assert.equal(A3.sameBuildProblem(root, fail, { ...fresh, at: '2026-12-18T16:00:00+01:00' }, 'ex-b'), null, '15:00Z, after the fail, written in another zone');
});

// a check-only fix has no pull request: a pass on a refined step is the proof that the check was at
// fault, so its fix bead needs no merge. With the step as it was, or a proof on a later build, it does
test('a fix bead with no merge closes an A3 only when the pass is on the failed build with the step refined', () => {
  const failed = () => {
    const h = intake();
    const { a3 } = h.fail();
    h.bash('delivery-lead', `bd create --id ex-guard --title 'The check reads the right log' --labels bug --metadata '{"a3":"${a3}"}'`);
    h.close = (proof) => h.a3('delivery-lead', `close ${a3} --fix ex-guard --proof ${proof} ${SECTIONS}`);
    h.refine = () => { const r = h.bash('delivery-lead', `${h.script('reality-check.js')} refine ${ID} --criterion 1 --step 1 --command 'node check-import.js' --match 'IMPORT-OK'`); assert.equal(r.code, 0, r.out); };
    h.pass = (version) => evIdOf(h.run(1, 'pass', version).out);
    return { h, a3 };
  };
  const as = failed().h;
  const same = as.close(as.pass('v1.4.2'));
  assert.notEqual(same.code, 0, same.out);
  assert.match(same.out, /ex-guard is not merged yet/);
  // a later build may hold a product fix, whatever was refined: the merge rule stays
  const later = failed().h;
  later.refine();
  later.deploy('e5550000', 'v1.4.3');
  const next = later.close(later.pass('v1.4.3'));
  assert.notEqual(next.code, 0, next.out);
  assert.match(next.out, /ex-guard is not merged yet/);
  // the pass rule reworded, or a step with no command added: nothing an existing step runs changed
  for (const edit of ["--pass-rule 'pass when the reply names a count'", "--add-step --action 'Look at the reply' --expect 'It names a count'"]) {
    const t = failed().h;
    const r = t.bash('delivery-lead', `${t.script('reality-check.js')} refine ${ID} --criterion 1 ${edit}`);
    assert.equal(r.code, 0, r.out);
    const kept = t.close(t.pass('v1.4.2'));
    assert.notEqual(kept.code, 0, `${edit}: ${kept.out}`);
    assert.match(kept.out, /ex-guard is not merged yet/, edit);
  }
  // a pull request on record is a change of the product, on the failed build with the step refined too
  const opened = failed().h;
  opened.refine();
  require('./lib/reviews.js').append(opened.root, '77', { type: 'request', head: 'a'.repeat(40), beads: ['ex-guard'], at: new Date().toISOString() }, 'delivery-lead');
  const held = opened.close(opened.pass('v1.4.2'));
  assert.notEqual(held.code, 0, held.out);
  assert.match(held.out, /ex-guard is not merged yet/);
  const { h, a3 } = failed();
  h.refine();
  const done = h.close(h.pass('v1.4.2'));
  assert.equal(done.code, 0, done.out);
  assert.match(done.out, /the check was at fault: its step was changed, so no merge is needed/);
  assert.equal(AN.a3s(h.root).find((x) => x.id === a3).closed.check_only, true);
});

// 459t.69: no product pull request is owed for a fault in the check or in a project's own records
test('an A3 closes with no fix bead when the check step was changed, on a later build too', () => {
  const h = intake();
  const { a3 } = h.fail();
  const close = (proof) => h.a3('delivery-lead', `close ${a3} --proof ${proof} ${SECTIONS}`);
  const unchanged = close(evIdOf(h.run(1, 'pass', 'v1.4.2').out));
  assert.equal(unchanged.code, 1, unchanged.out);
  assert.match(unchanged.out, /no check step of the failed criterion changed/);
  assert.equal(h.bash('delivery-lead', `${h.script('reality-check.js')} refine ${ID} --criterion 1 --step 1 --command 'node check-import.js' --match 'IMPORT-OK'`).code, 0);
  h.deploy('e5550000', 'v1.4.3');
  const done = close(evIdOf(h.run(1, 'pass', 'v1.4.3').out));
  assert.equal(done.code, 0, done.out);
  assert.match(done.out, /fixes the changed check step, proved by/);
  assert.equal(AN.a3s(h.root).find((x) => x.id === a3).closed.check_only, true);
});

// a commit's time has whole seconds: the first one after the failed row, waited out so a later pass is after it
function nextSecond(h) {
  const t = (Math.floor(Date.parse(G.readEvidence(h.root, ID)[0].at) / 1000) + 1) * 1000;
  while (Date.now() <= t) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  return new Date(t).toISOString();
}

// a project's own records: a repository with a main branch, one commit per call, dated as asked
function recordsRepo(dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'records-'))) {
  const git = (args, at) => require('child_process').execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, ...(at ? { GIT_COMMITTER_DATE: at, GIT_AUTHOR_DATE: at } : {}) } }).trim();
  git(['init', '-q', '-b', 'main']); git(['config', 'user.email', 't@t']); git(['config', 'user.name', 't']);
  const commit = (file, at, message = file) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.appendFileSync(path.join(dir, file), 'x\n');
    git(['add', '--', file]); git(['commit', '-q', '-m', message], at);
    return git(['rev-parse', 'HEAD']);
  };
  commit('README.md', '2001-01-01T00:00:00Z');
  return { dir, git, commit };
}

test('an A3 closes on a commit of a project\'s records on main, later than the failed row, and names it', () => {
  const h = intake();
  const { a3 } = h.fail();
  const r = recordsRepo();
  const page = '.delivery/product-map.md';
  const soon = nextSecond(h);
  const later = '2099-01-01T00:00:00Z';
  const old = r.commit(page, '2002-01-01T00:00:00Z');
  const mixed = (() => { fs.writeFileSync(path.join(r.dir, 'app.js'), '1'); r.git(['add', 'app.js']); return r.commit(page, soon); })();
  const book = r.commit('.delivery/reviews/a3-x.md', soon);
  const written = ['feature-map.json', 'feature-map.md', 'plans/2026-01-01.json', 'waves.ndjson', 'operator/records/x.ndjson', 'owner-queue/q.ndjson', 'handoffs/x.md', 'goal.json', 'team/denylist.txt'].map((f) => [r.commit(`.delivery/${f}`, soon), /changes only the records of the work itself/]);
  const own = ['plan: up to date with what shipped', 'plan: up to date with what shipped (PR 57)', 'product map: brought up to date'].map((s) => [r.commit(page, soon, s), /is a commit the plugin made by itself/]);
  r.git(['checkout', '-q', '-b', 'side']);
  const side = r.commit('.delivery/notes.md', soon);
  r.git(['checkout', '-q', 'main']);
  const good = r.commit(page, soon, 'product map: a note on the onboarding row, PR 57');
  const team = r.commit('.delivery/team/team.json', soon);
  const early = evIdOf(h.run(1, 'pass', 'v1.4.2').out);
  const after = r.commit(page, later);
  const close = (commit, proof = early) => h.a3('delivery-lead', `close ${a3} --proof ${proof} --commit ${commit} --records '${r.dir}' ${SECTIONS}`);
  for (const [commit, why] of [
    [old, /is older than the failed row/],
    [mixed, /changes more than a project's own records/],
    [book, /changes only the records of the work itself/],
    ...written,
    ...own,
    [side, /is not on the main branch/],
    ['0000000', /is not a commit of/],
    ['main', /is not a commit of/],
    [after, /did not pass after/],
  ]) {
    const no = close(commit);
    assert.equal(no.code, 1, `${why}: ${no.out}`);
    assert.match(no.out, why);
  }
  const alone = h.a3('delivery-lead', `close ${a3} --proof ${early} --records '${r.dir}' ${SECTIONS}`);
  assert.equal(alone.code, 1, alone.out);
  assert.match(alone.out, /--records names where --commit is/);
  const done = close(good);
  assert.equal(done.code, 0, done.out);
  const second = h.a3('reality-checker', `new --trigger andon:${G.readEvidence(h.root, ID)[0].id} --problem 'Files dropped in plain chat did not arrive: the import never saw the CSV.'`);
  const again = /^(a3-[a-z0-9-]+):/.exec(second.out)[1];
  const byTeam = h.a3('delivery-lead', `close ${again} --proof ${early} --commit ${team} --records '${r.dir}' ${SECTIONS}`);
  assert.equal(byTeam.code, 0, byTeam.out);
  const closed = AN.a3s(h.root).find((x) => x.id === a3).closed;
  assert.equal(closed.commit, good);
  assert.equal(closed.records, path.basename(r.dir));
  assert.match(fs.readFileSync(path.join(h.root, AN.a3File(a3)), 'utf8'), new RegExp(`fixed_by_commit: ${good} `));
  assert.match(h.a3('delivery-lead', 'list').out, new RegExp(`fixes commit ${good.slice(0, 12)} of records-`));
});

test('without --records the commit is read in the project itself', () => {
  const h = intake();
  const { a3 } = h.fail();
  const good = recordsRepo(h.root).commit('.delivery/product-map.md', nextSecond(h));
  const done = h.a3('delivery-lead', `close ${a3} --proof ${evIdOf(h.run(1, 'pass', 'v1.4.2').out)} --commit ${good} ${SECTIONS}`);
  assert.equal(done.code, 0, done.out);
  assert.equal(AN.a3s(h.root).find((x) => x.id === a3).closed.records, path.basename(h.root));
});

test('a fix bead that is not merged holds its A3 open, commit or not', () => {
  const h = intake();
  const { a3 } = h.fail();
  h.bash('delivery-lead', `bd create --id ex-open --title 'Files arrive' --labels bug --metadata '{"a3":"${a3}"}'`);
  require('./lib/reviews.js').append(h.root, '77', { type: 'request', head: 'a'.repeat(40), beads: ['ex-open'], at: new Date().toISOString() }, 'delivery-lead');
  const r = recordsRepo();
  const good = r.commit('.delivery/product-map.md', nextSecond(h));
  const no = h.a3('delivery-lead', `close ${a3} --fix ex-open --proof ${evIdOf(h.run(1, 'pass', 'v1.4.2').out)} --commit ${good} --records '${r.dir}' ${SECTIONS}`);
  assert.equal(no.code, 1, no.out);
  assert.match(no.out, /ex-open is not merged yet/);
  // with no pull request on record either: the commit settles its own fix, never the named bead's
  h.bash('delivery-lead', `bd create --id ex-nopr --title 'Files arrive again' --labels bug --metadata '{"a3":"${a3}"}'`);
  const bare = h.a3('delivery-lead', `close ${a3} --fix ex-nopr --proof ${evIdOf(h.run(1, 'pass', 'v1.4.2').out)} --commit ${good} --records '${r.dir}' ${SECTIONS}`);
  assert.equal(bare.code, 1, bare.out);
  assert.match(bare.out, /ex-nopr is not merged yet/);
});

test('one fix bead that names several A3s in a3: serves each of them', () => {
  const h = intake();
  const { ev, a3 } = h.fail();
  h.bash('delivery-lead', `bd create --id ex-class --title 'Matches are literal' --labels bug --metadata '{"a3":"a3-delivery-lead-99, ${a3}"}'`);
  h.merged('ex-class', 602);
  h.deploy('e5550000', 'v1.4.3');
  const done = h.a3('delivery-lead', `close ${a3} --fix ex-class --proof ${evIdOf(h.run(1, 'pass', 'v1.4.3').out)} ${SECTIONS}`);
  assert.equal(done.code, 0, `${ev} ${done.out}`);

  // the stops, the claim check and the status read the same list
  const root = makeProject();
  const beads = {};
  const one = stopIn(root, 'ex-col-1', 'collection', beads);
  const two = stopIn(root, 'ex-col-2', 'collection', beads);
  AN.append(root, { type: 'a3-open', trigger: `andon:${one}`, at: '2026-10-17T22:00:00Z' }, 'delivery-lead');
  AN.append(root, { type: 'a3-open', trigger: `andon:${two}`, at: '2026-10-17T22:01:00Z' }, 'delivery-lead');
  const [first, second] = AN.a3s(root).map((x) => x.id);
  const work = { id: 'ex-a3-work', labels: ['bug'], status: 'open', metadata: { area: 'collection', a3: `${first},${second}` } };
  const beadOf = (id) => beads[id] || null;
  assert.deepEqual(AN.claimFindings(work, { root, beadOf, ci: { red: false } }).filter((f) => f.level === 'block'), []);
  const stops = AN.summary(root, { beadOf, ci: { red: false }, fixBeads: [work] }).stops;
  assert.deepEqual(stops.map((s) => s.stage), ['a fix is planned', 'a fix is planned']);
  // one symptom per A3 it names, each read by that record's class of defect
  for (const [id, cls] of [[first, 'Matches read as patterns'], [second, 'Checks read the wrong log']]) {
    fs.mkdirSync(path.dirname(path.join(root, AN.a3File(id))), { recursive: true });
    fs.writeFileSync(path.join(root, AN.a3File(id)), `## Class of defect\n${cls}\n`);
  }
  assert.deepEqual(AN.symptomsOf(root, work), ['class matches read as patterns', 'class checks read the wrong log']);
});

test('the refusal for an unlinked fix keeps the A3s the bead already names', () => {
  const h = intake();
  const { a3 } = h.fail();
  h.bash('delivery-lead', `bd create --id ex-else --title 'Another failure' --labels bug --metadata '{"a3":"a3-delivery-lead-99"}'`);
  const r = h.a3('delivery-lead', `close ${a3} --fix ex-else --proof x ${SECTIONS}`);
  assert.match(r.out, new RegExp(`bd update ex-else --metadata '\\{"a3":"a3-delivery-lead-99, ${a3}"\\}'`));
});

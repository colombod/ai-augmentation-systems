// scripts/andon.test.js — stop the line (R-22) replayed on Vault moments, through role
// sessions with real role markers (testing/role-harness.js). A stop shows in what the plan and the Delivery Manager's
// pass offer (h.offered); the role gate's refusal of the claim is in lib/claim-gate.test.js. The moments: the 10-17 intake failure in
// the real app, the 2-day red nightly (#195) and the ChatGPT desktop fix chain (#453 to #480, 16 PRs in
// 7 days).
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const AN = require('./lib/andon.js');
const { harness, evIdOf } = require('./testing/role-harness.js');
const { makeProject, storyBead } = require('./testing/gate-fixture.js');
const { teamStatus, renderStatus } = require('./team-status.js');

const ID = 'ex-vault-0n9-3';
const story = (id, over = {}) => ({ id, title: `Story ${id}`, parent: 'ex-vault-ph1', labels: ['roadmap', 'phase-1', 'story'], ...over, metadata: { surface: 'S1', area: 'collection', ...(over.metadata || {}) } });
const H = (n) => `${String(n).padStart(4, '0')}${'a'.repeat(36)}`;
const GREEN = [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }];

// 10-17: vault-0n9.3 deployed to the real app, its Reality Checker run, the next story in the same area
function intake(more = {}) {
  const beads = {
    [ID]: storyBead({ assignee: 'dev@pc/builder-1', metadata: { story: 'vault-0n9-3', authors: [{ actor: 'dev@pc/builder-1', role: 'builder' }] } }),
    'ex-vault-0n9-4': story('ex-vault-0n9-4'),
    'ex-trade-1': story('ex-trade-1', { metadata: { area: 'trade' } }),
    ...more,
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
  return h;
}

test('R-22 10-17: the intake fails in the real app; the area stops, the fix goes on, and it lifts only on a pass and a closed A3', () => {
  const h = intake();
  h.deploy('d478aa11', 'v1.4.2');
  const fail = h.run(1, 'fail', 'v1.4.2');
  assert.equal(fail.code, 0, fail.deny || fail.out);
  const ev = evIdOf(fail.out);
  assert.match(fail.out, new RegExp(`andon:${ev} raised: area collection stops \\(fixes only\\)`));
  // 21:09: a new feature in the area is no longer offered; another area goes on
  assert.equal(h.offered('ex-vault-0n9-4'), false);
  assert.equal(h.offered('ex-trade-1'), true, 'only the stopped area waits');
  // the Reality Checker drafts the problem from its evidence; the cause is not its to write
  assert.match(h.a3('reality-checker', `new --trigger andon:${ev} --cause 'x'`).out, /drafts the problem, evidence and expected sections only \(not cause\)/);
  const draft = h.a3('reality-checker', `new --trigger andon:${ev} --problem 'Files dropped in plain chat did not arrive: the import never saw the CSV.'`);
  assert.equal(draft.code, 0, draft.deny || draft.out);
  const a3 = /^(a3-[a-z0-9-]+):/.exec(draft.out)[1];
  const text = fs.readFileSync(path.join(h.root, '.delivery', 'reviews', `${a3}.md`), 'utf8');
  assert.match(text, /## Evidence row\n<!--[^\n]*-->\nev-ex-vault-0n9-3-1: criterion 1 failed on S1 at d478aa11/);
  assert.match(h.a3('builder-1', `close ${a3} --fix x --proof y`).out, /closing an A3 is the Delivery Manager's or Product Manager's/);
  // the Delivery Manager links the fix to the failed row; the fix is offered
  assert.equal(h.bash('delivery-lead', `bd create --id ex-fix-intake --title 'Files do not arrive in plain chat' --labels bug --metadata '{"fixes":"${ev}","area":"collection"}'`).code, 0);
  assert.equal(h.offered('ex-fix-intake'), true, 'a linked fix is never stopped');
  h.bash('builder-1', 'bd update ex-fix-intake --claim');
  // the CoS words it plainly
  assert.match(h.bash('chief-of-staff', `${h.script('andon.js')} show --plain`).out, /^The collection area is stopped until we fix why files dropped in plain chat did not arrive: the import never saw the CSV; the fix is being built\.$/);
  // in review: the Chief of Staff's line and the Delivery Manager's status follow the fix
  require('./lib/reviews.js').append(h.root, '501', { type: 'request', head: H(501), owner: 'builder-1', beads: ['ex-fix-intake'], at: new Date().toISOString() }, 'delivery-lead');
  assert.match(h.bash('chief-of-staff', `${h.script('andon.js')} show --plain`).out, /; the fix is in review\.$/);
  const bd = { show: (x) => h.db().issues[x] || null, list: ({ label }) => Object.values(h.db().issues).filter((b) => (b.labels || []).includes(label)) };
  assert.match(renderStatus(teamStatus(h.root, { bdCheck: () => false, bd }), null), /^Stopped: area collection \(ev-ex-vault-0n9-3-1 failed on the customer's app\); needs a fix deployed and passing its check, then a closed A3; A3 a3-reality-checker-1 open; the fix is in review\nA3 open: 1 \(a3-reality-checker-1\)/m);
  require('./lib/reviews.js').append(h.root, '501', { type: 'merged', head: H(501), beads: ['ex-fix-intake'], at: new Date().toISOString() }, 'delivery-lead');
  // no close without the proving pass; the pass alone does not lift it
  const sections = "--cause 'The connector read only https links; plain chat hands the tool a local path.' --class 'Every tool that takes a file assumed an https link.' --countermeasure 'All file tools take both forms; a contract test feeds each a local path.' --check 'The reality check on the deployed build passed.'";
  assert.match(h.a3('delivery-lead', `close ${a3} --fix ex-fix-intake --proof ${ev} ${sections}`).out, /is not a pass of criterion 1 of ex-vault-0n9-3 after ev-ex-vault-0n9-3-1/);
  h.deploy('e5550000', 'v1.4.3');
  const pass = h.run(1, 'pass', 'v1.4.3');
  assert.equal(pass.code, 0, pass.out);
  assert.equal(h.offered('ex-vault-0n9-4'), false, 'a pass without a closed A3 keeps the stop');
  const closed = h.a3('delivery-lead', `close ${a3} --fix ex-fix-intake --proof ${evIdOf(pass.out)} ${sections}`);
  assert.equal(closed.code, 0, closed.out);
  assert.equal(h.offered('ex-vault-0n9-4'), true, 'the area resumes');
  assert.match(fs.readFileSync(path.join(h.root, '.delivery', 'reviews', `${a3}.md`), 'utf8'), /## Class of defect\n<!--[^\n]*-->\nEvery tool that takes a file assumed an https link\./);
});

// the A3 of a failed check of criterion 1 on a story-less bug bead, its fix merged and the fix deployed:
// what is left is a later pass and the close
const BUG_DONE = 'Done when: (1) the import shows the card count; and (2) the import names the deck.';
function bugA3() {
  const BUG = 'ex-bug-7';
  const h = intake({ [BUG]: storyBead({ id: BUG, title: 'The count is missing', labels: ['bug'], parent: null, assignee: 'dev@pc/builder-1', description: BUG_DONE, metadata: { story_file: undefined, roadmap_ref: undefined, initiative: 'vault', authors: [{ actor: 'dev@pc/builder-1', role: 'builder' }] } }) });
  let k = 0;
  const run = (n, result, version) => {
    const f = path.join(h.root, '.delivery', 'evidence', 'artifacts', BUG, `run-${++k}.txt`);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, `run ${k}: ${result}\n`);
    return h.bash('reality-checker', `${h.script('reality-check.js')} run-record ${BUG} --criterion ${n} --result ${result} --artifact ${f} --observed-version ${version}`);
  };
  const deploy = (sha, version) => { const r = h.bash('delivery-lead', `${h.script('evidence.js')} state ${BUG} deployed --sha ${sha} --version ${version}`); assert.equal(r.code, 0, r.out); const p = h.bash('delivery-lead', `${h.script('reality-check.js')} plan ${BUG}`); assert.equal(p.code, 0, p.out); };
  deploy('d478aa11', 'v1.4.2');
  const fail = run(1, 'fail', 'v1.4.2');
  assert.equal(fail.code, 0, fail.deny || fail.out);
  const ev = evIdOf(fail.out);
  const draft = h.a3('reality-checker', `new --trigger andon:${ev} --problem 'After the import finished, the summary showed no card count at all.'`);
  assert.equal(draft.code, 0, draft.deny || draft.out);
  const a3 = /^(a3-[a-z0-9-]+):/.exec(draft.out)[1];
  assert.equal(h.bash('delivery-lead', `bd create --id ex-fix-count --title 'Count the cards' --labels bug --metadata '{"fixes":"${ev}","area":"collection"}'`).code, 0);
  require('./lib/reviews.js').append(h.root, '502', { type: 'merged', head: H(502), beads: ['ex-fix-count'], at: new Date().toISOString() }, 'delivery-lead');
  const sections = "--cause 'The count was read before the import finished.' --class 'Every summary read state before its job ended.' --countermeasure 'Summaries wait on the job; a test reads each after it ends.' --check 'The reality check on the deployed build passed.'";
  deploy('e5550000', 'v1.4.3');
  return { h, BUG, ev, a3, run, close: (proof) => h.a3('delivery-lead', `close ${a3} --fix ex-fix-count --proof ${proof} ${sections}`) };
}

// 6y3: a bug bead with no story file states its criteria in its own "Done when:" (pinned at deploy); its
// A3 closes on a later pass of the same criterion, read from those criteria as the done gate reads them
// bd replaces a bead's metadata on --metadata, so a person changing one key writes the bead's metadata with
// that key changed, as every writer in the plugin does (rv-205): a null in the patch removes the key
function setMeta(h, id, patch) {
  const shown = JSON.parse(h.bash('delivery-lead', `bd show ${id} --json`).out);
  const bead = Array.isArray(shown) ? shown[0] : shown;
  const meta = { ...((bead && bead.metadata) || {}), ...patch };
  for (const [k, v] of Object.entries(patch)) if (v === null) delete meta[k];
  // bd merges what --metadata gives, so a key goes only by name, and never in the same call
  const gone = Object.entries(patch).filter(([, v]) => v === null).map(([k]) => ` --unset-metadata ${k}`).join('');
  if (gone) h.bash('delivery-lead', `bd update ${id}${gone}`);
  return h.bash('delivery-lead', `bd update ${id} --metadata '${JSON.stringify(meta)}'`);
}

test('R-22 6y3: the A3 of a failed check on a bug bead with no story file closes on a later pass of the same criterion', () => {
  const { h, BUG, ev, a3, run, close } = bugA3();
  // the draft says what was expected: the criterion as the bead itself words it
  assert.match(h.a3('delivery-lead', `show ${a3}`).out, /Criterion 1: the import shows the card count/);
  // a pass of another criterion proves nothing
  const other = run(2, 'pass', 'v1.4.3');
  assert.match(close(evIdOf(other.out)).out, new RegExp(`is not a pass of criterion 1 of ${BUG} after ${ev}`));
  const pass = run(1, 'pass', 'v1.4.3');
  assert.equal(pass.code, 0, pass.deny || pass.out);
  const proof = evIdOf(pass.out);
  // criterion 2 cut from what the bead states after its criteria were pinned (metadata.criteria wins over
  // the description): the pass proves nothing until the failure is re-read against what it states now
  assert.equal(setMeta(h, BUG, { criteria: ['the import shows the card count'] }).code, 0);
  const cut = close(proof);
  assert.notEqual(cut.code, 0, cut.out);
  assert.match(cut.out, new RegExp(`the criteria of ${BUG} changed: the criteria stated on the bead changed since its check was pinned`));
  assert.match(cut.out, /re-reading against the criteria/);
  assert.equal(setMeta(h, BUG, { criteria: null }).code, 0);
  const closed = close(proof);
  assert.equal(closed.code, 0, closed.out);
});

// 6y3: the pinned criteria hold when the bead later names a story file that was not made ready under the
// owner's record after the pin; the story's criteria do not replace them
test('R-22 6y3: a story-less bug bead pinned at deploy that later names a story file cannot close its A3 on that story', () => {
  const { h, BUG, run, close } = bugA3();
  const pass = run(1, 'pass', 'v1.4.3');
  assert.equal(pass.code, 0, pass.deny || pass.out);
  assert.equal(setMeta(h, BUG, { story_file: 'vault-0n9-3.md' }).code, 0);
  const r = close(evIdOf(pass.out));
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`the criteria of ${BUG} changed: the bead's own criteria were pinned \\(.+\\) and it now names story file vault-0n9-3\\.md`));
});

// fbk: a stop halts new building, never the proving of what is already deployed
test('R-22 fbk: under a red main, the watchdog counts a check of a shipped story as startable in the Reality Checker\'s hands, and nothing else', () => {
  const shipped = story('ex-vault-0n9-2', { labels: ['roadmap', 'phase-1', 'story', 'state-merged', 'state-deployed'], metadata: { deployed_sha: '235e4a04b3' } });
  const traded = story('ex-trade-0', { labels: ['roadmap', 'phase-1', 'story', 'state-merged', 'state-deployed'], metadata: { area: 'trade', deployed_sha: '235e4a04b3' } });
  const unbuilt = story('ex-vault-0n9-5');
  // verified already, then deployed again: its new check is still the proving of shipped work
  const proven = story('ex-vault-0n9-1', { labels: ['roadmap', 'phase-1', 'story', 'state-merged', 'state-deployed', 'state-verified'], metadata: { deployed_sha: '235e4a04b3' } });
  const rc = (id, parent, over = {}) => ({ id, title: `Reality check of ${parent}`, parent, labels: ['reality-check'], ...over });
  const beads = {
    [shipped.id]: shipped,
    [traded.id]: traded,
    [unbuilt.id]: unbuilt,
    [proven.id]: proven,
    'ex-vault-0n9-1-rc-235e4a0': rc('ex-vault-0n9-1-rc-235e4a0', proven.id, { metadata: { reality_check_for: proven.id, deployed_sha: '235e4a04b3' } }),
    // a check that names itself checks nothing, even when it carries a shipped state
    'ex-rc-self': { id: 'ex-rc-self', title: 'Reality check', labels: ['reality-check', 'state-deployed'], metadata: { area: 'collection', reality_check_for: 'ex-rc-self', deployed_sha: '235e4a04b3' } },
    // as reality-check.js plan dispatches it, and a hand-made check child with only the label
    'ex-vault-0n9-2-rc-235e4a0': rc('ex-vault-0n9-2-rc-235e4a0', shipped.id, { metadata: { reality_check_for: shipped.id, deployed_sha: '235e4a04b3' } }),
    'ex-vault-0n9-2.2': rc('ex-vault-0n9-2.2', shipped.id),
    'ex-vault-0n9-2.9': rc('ex-vault-0n9-2.9', shipped.id, { created_by: 'dev@pc/builder-2' }),
    'ex-trade-0-rc-235e4a0': rc('ex-trade-0-rc-235e4a0', traded.id, { metadata: { reality_check_for: traded.id, deployed_sha: '235e4a04b3' } }),
    'ex-trade-0.2': rc('ex-trade-0.2', traded.id),
    // not checks of shipped work: an unbuilt story's check, a labelled bug with nothing it checks, one naming another bead
    'ex-vault-0n9-5-rc-aaaaaaa': rc('ex-vault-0n9-5-rc-aaaaaaa', unbuilt.id, { metadata: { reality_check_for: unbuilt.id } }),
    'ex-rc-bug': { id: 'ex-rc-bug', title: 'Reality checks are slow', labels: ['bug', 'reality-check'], metadata: { area: 'collection' } },
    'ex-rc-odd': rc('ex-rc-odd', unbuilt.id, { metadata: { reality_check_for: shipped.id } }),
    // building under a shipped story: a child task without the label, and a story that carries it
    'ex-vault-0n9-2.3': { id: 'ex-vault-0n9-2.3', title: 'Follow-up work on the shipped story', parent: shipped.id, labels: [] },
    'ex-vault-0n9-6': story('ex-vault-0n9-6', { parent: shipped.id, labels: ['roadmap', 'phase-1', 'story', 'reality-check'], metadata: { story_file: 'vault-0n9-6.md' } }),
  };
  const red = { red: true, branch: 'main', since: '2026-10-09' };
  const beadOf = (x) => beads[x];
  const held = (id, prover) => Boolean(AN.ciRedBlock(beadOf(id), red, { ok: false }, { beadOf, prover }));
  for (const id of ['ex-vault-0n9-2-rc-235e4a0', 'ex-vault-0n9-2.2', 'ex-vault-0n9-2.9', 'ex-vault-0n9-1-rc-235e4a0', 'ex-trade-0-rc-235e4a0', 'ex-trade-0.2']) {
    assert.equal(held(id, true), false, id);
    assert.equal(held(id, false), true, `${id} in a builder's hands is building`);
  }
  for (const id of [unbuilt.id, 'ex-vault-0n9-5-rc-aaaaaaa', 'ex-rc-bug', 'ex-rc-odd', 'ex-vault-0n9-2.3', 'ex-vault-0n9-6']) assert.equal(held(id, true), true, `${id} is no check of shipped work, whoever takes it`);
  assert.equal(AN.checksShipped(beads['ex-rc-self'], beadOf), false, 'it checks nothing');
  assert.equal(AN.checksShipped({ id: 'ex-rc-kid', parent: shipped.id, labels: ['story', 'reality-check'] }, beadOf), true, 'a child that bd gave its parent\'s story label');
});

test('R-22: an A3 close needs every section, the fix beads and a pass on the deployed version; one A3 per failure', () => {
  const h = intake();
  h.deploy('d478aa11', 'v1.4.2');
  const ev = evIdOf(h.run(1, 'fail', 'v1.4.2').out);
  const a3 = /^(a3-[a-z0-9-]+):/.exec(h.a3('delivery-lead', `new --trigger andon:${ev}`).out)[1];
  assert.match(h.a3('product-manager', `new --trigger andon:${ev}`).out, new RegExp(`${a3} is already open for andon:${ev}`));
  assert.match(h.a3('delivery-lead', `close ${a3} --fix ex-trade-1 --proof ${ev}`).out, /has no Problem as observed on the surface, Root cause, Class of defect, Fix across the class, Check that proves it/);
  assert.match(h.a3('delivery-lead', 'new --trigger andon:ev-ex-vault-0n9-3-9').out, /not a failed check row/);
  assert.match(h.a3('delivery-lead', 'list').out, new RegExp(`${a3} open andon:${ev} \\(area collection\\); missing: Problem`));
  assert.match(h.bash('chief-of-staff', `${h.script('a3.js')} new --trigger andon:${ev}`).out, /an A3 is the Delivery Manager's or Product Manager's to write \(this session is chief-of-staff\)/);
});

const RED = (day, n) => ({ databaseId: n, workflowName: 'nightly', status: 'completed', conclusion: 'failure', headSha: 'c195aa00', createdAt: `2026-10-${day}T02:00:00Z`, url: `https://github.com/example/example/actions/runs/${n}`, headBranch: 'main' });
const OK = (name, day, n) => ({ databaseId: n, workflowName: name, status: 'completed', conclusion: 'success', headSha: 'c195aa00', createdAt: `2026-10-${day}T03:00:00Z`, url: `https://github.com/example/example/actions/runs/${n}`, headBranch: 'main' });

test('R-22 #195: two days of red nightly on main stop new claims across the product until green; the A3\'s own work goes on', () => {
  const h = harness({ beads: { 'ex-a': story('ex-a'), 'ex-b': story('ex-b', { metadata: { area: 'trade' } }) }, runs: [OK('nightly', '08', 1), RED('09', 2), RED('10', 3), OK('test', '10', 4)] });
  // the nightly is scheduled: the team names it among its required workflows
  const tj = path.join(h.root, '.delivery', 'team', 'team.json');
  fs.writeFileSync(tj, JSON.stringify({ ...JSON.parse(fs.readFileSync(tj, 'utf8')), required_workflows: ['nightly', 'test'] }));
  for (const id of ['ex-a', 'ex-b']) assert.equal(h.offered(id), false, id);
  const a3 = /^(a3-[a-z0-9-]+):/.exec(h.bash('delivery-lead', `${h.script('a3.js')} new --trigger ci:main --problem 'The nightly fails on main.'`).out)[1];
  h.bash('delivery-lead', `bd create --id ex-nightly --title 'Make the nightly green' --metadata '{"a3":"${a3}"}'`);
  assert.equal(h.offered('ex-nightly'), true, 'the A3\'s own work');
  assert.match(h.bash('delivery-lead', `${h.script('andon.js')} show`).out, /Stopped: CI on example\/example main red since 2026-10-09T02:00:00Z \(gh: nightly, https:\/\/github\.com\/example\/example\/actions\/runs\/3\); fixes only until every required workflow is green \(a3-delivery-lead-1 open\)/);
  h.setRuns([OK('nightly', '11', 5), RED('09', 2), RED('10', 3)]);
  assert.equal(h.offered('ex-a'), true, 'green again: the product resumes');
});

test('R-22: where gh cannot read CI, the Delivery Manager\'s `ci main red` row stops claims; the A3\'s work goes on; green lifts it', () => {
  const h = harness({ beads: { 'ex-a': story('ex-a'), 'ex-b': story('ex-b'), 'ex-fix': { id: 'ex-fix', title: 'fix' } } });
  const ci = (args) => h.bash('delivery-lead', `${h.script('andon.js')} ci ${args}`);
  assert.match(h.bash('builder-1', `${h.script('andon.js')} ci red --sha c195aa00 --run 195`).out, /the Delivery Manager's to do/);
  assert.match(ci('red --sha c195aa00 --run 195').out, /the plan holds new work across the product/);
  assert.equal(h.offered('ex-a'), false);
  const a3 = /^(a3-[a-z0-9-]+):/.exec(h.bash('delivery-lead', `${h.script('a3.js')} new --trigger ci:main`).out)[1];
  h.bash('delivery-lead', `bd update ex-fix --metadata '{"a3":"${a3}"}'`);
  assert.equal(h.offered('ex-fix'), true, 'the A3\'s own work');
  h.bash('delivery-lead', `bd update ex-fix --metadata '{"a3":"${a3}","merged_pr":"9","merged_sha":"c900aa00"}' --add-label state-merged`);
  const sections = "--problem 'The nightly run fails on main every night since the 9th.' --evidence 'Run 195 failed on main at c195aa00 in the fixture step.' --expected 'Every run of every required workflow on main is green.' --cause 'A fixture read the wall clock and broke at midnight in UTC.' --class 'Tests that read the wall clock directly instead of an injected one.' --countermeasure 'One injected clock for every test that needs time, and a lint rule.' --check 'Run 196 on main passed with the injected clock in place.'";
  const close = (proof) => h.bash('delivery-lead', `${h.script('a3.js')} close ${a3} --fix ex-fix --proof '${proof}' ${sections}`);
  assert.match(close('run 196 green').out, /CI is still red on main: every required workflow must be green again/);
  const green = /^(an-[a-z0-9-]+):/.exec(ci('green --sha c196aa00 --run 196').out)[1];
  assert.match(close('run 196 green').out, /is not a green CI run on main after the red run: gh cannot read CI here/);
  assert.equal(h.offered('ex-a'), true, 'green lifts it');
  assert.equal(close(green).code, 0);
  ci('red --sha c197aa00 --run 197');
  assert.equal(h.offered('ex-b'), false, 'a new red after the close stops again');
  ci('green --sha c198aa00 --run 198');
  assert.equal(h.offered('ex-b'), true);
});

test('R-22: a flaky test warns and wants an A3 within 24 h; a confirmed one with none opened stops its area (D3)', () => {
  const root = makeProject();
  const h = harness({ root, beads: { 'ex-a': story('ex-a'), 'ex-b': story('ex-b'), 'ex-c': story('ex-c', { metadata: { area: 'trade' } }) } });
  const r = h.bash('builder-2', `${h.script('andon.js')} flaky import.spec --sha c195aa00 --fail-run 201 --pass-run 202 --area collection`);
  assert.match(r.out, /import\.spec is flaky on c195aa00; warning w-.*Its A3 is due by .*it is unconfirmed until the Delivery Manager confirms it/);
  assert.equal(h.offered('ex-a'), true);
  // 25 hours later, with no A3
  const andon = require('./andon.js');
  andon.main(['flaky', 'search.spec', '--sha', 'c195aa00', '--fail-run', '1', '--pass-run', '2', '--area', 'collection'], { who: { root, roleId: 'delivery-lead', instance: 'delivery-lead' }, now: new Date(Date.now() - 25 * 3600e3).toISOString() });
  assert.equal(h.offered('ex-b'), false);
  assert.equal(h.offered('ex-c'), true, 'another area goes on');
});

const fixPr = (n) => ({ headRefOid: H(n), headRefName: 'team/builder-1', mergeable: 'MERGEABLE', statusCheckRollup: GREEN, files: [{ path: 'desktop/loader.js', additions: 20, deletions: 5 }], body: `Fixes the desktop loader.\n\nRefs ex-${n}\nDoc-impact: none (a test fixture)`, title: `Desktop loader fix ${n}` });
const fixBead = (n) => ({ id: `ex-${n}`, title: `Desktop app loader blank again (${n})`, labels: ['bug'], status: 'in_progress', assignee: 'dev@pc/builder-1', metadata: { fixes: 'ex-desk' } });

test('R-22 #453 to #480: the second fix on the desktop loader within 48 h requires a spike; a later fix is still offered, and the Delivery Manager acknowledges the chain', () => {
  const desk = story('ex-desk', { labels: ['story', 'state-merged'], metadata: { area: 'desktop', merged_pr: '1', merged_sha: 'd478aa11' } });
  const h = harness({ beads: { 'ex-desk': desk, 'ex-453': fixBead(453), 'ex-455': fixBead(455), 'ex-457': { ...fixBead(457), status: 'open', assignee: '' }, 'ex-459': { ...fixBead(459), status: 'open', assignee: '' } }, prs: { 453: fixPr(453), 455: fixPr(455) } });
  const ship = (n) => {
    h.bash('delivery-lead', `${h.script('review.js')} request ${n} --reviewer builder-2`);
    h.bash('builder-2', `${h.script('review.js')} record ${n} --head ${H(n)} --result pass --summary 'loader test passes'`);
    const m = h.bash('delivery-lead', `gh pr merge ${n} -R example/example --match-head-commit ${H(n)} --squash`);
    assert.equal(m.deny, null, m.deny);
    return h.bash('delivery-lead', `${h.script('merge-gate.js')} merged ${n}`);
  };
  assert.doesNotMatch(ship(453).out, /fix on fix/);
  const second = ship(455);
  assert.match(second.out, /fix on fix: ex-desk was fixed in PRs 453, 455 within 48 h\. Spike ex-455-spike created: find the cause before another fix/);
  const spike = h.db().issues['ex-455-spike'];
  assert.deepEqual([spike.labels, spike.metadata.decision_rule], [['spike'], 'a cause found: fix across the class; none found: stop fixing and change the design']);
  assert.equal(h.offered('ex-457'), true, 'never a block');
  const chain = AN.chains(h.root)[0].id;
  assert.match(h.bash('builder-1', `${h.script('andon.js')} ack ${chain} --reason x`).out, /the Delivery Manager's to do/);
  assert.equal(h.bash('delivery-lead', `${h.script('andon.js')} ack ${chain} --reason 'the loader raced the window: one ready event now'`).code, 0);
  // after the answer, one more fix alone is no new chain
  const later = AN.fixChain(h.root, { pr: 455, bd: { show: (x) => h.db().issues[x] || null }, who: { roleId: 'delivery-lead', instance: 'delivery-lead' } });
  assert.deepEqual(later, []);
});

test('R-22: fixes on one symptom 49 h apart are no chain; the same A3 class is one symptom', () => {
  const root = makeProject();
  const R = require('./lib/reviews.js');
  const mem = new Map();
  const bd = { show: (id) => mem.get(id) || null, create: ({ id, labels, metadata }) => { mem.set(id, { id, labels, metadata, status: 'open' }); return id; } };
  const who = { root, roleId: 'delivery-lead', instance: 'delivery-lead' };
  const merge = (n, at, meta) => { mem.set(`ex-${n}`, { id: `ex-${n}`, labels: ['bug'], metadata: meta }); R.append(root, String(n), { type: 'merged', beads: [`ex-${n}`], at }, 'delivery-lead'); return AN.fixChain(root, { pr: n, bd, now: at, who }); };
  merge(1, '2026-10-10T00:00:00Z', { fixes: 'ex-desk' });
  assert.deepEqual(merge(2, '2026-10-12T01:00:00Z', { fixes: 'ex-desk' }), []);
  fs.mkdirSync(path.join(root, '.delivery', 'reviews'), { recursive: true });
  for (const id of ['a3-x-1', 'a3-x-2']) fs.writeFileSync(path.join(root, '.delivery', 'reviews', `${id}.md`), '## Class of defect\nEvery tool that takes a file assumed an https link.\n');
  merge(3, '2026-10-14T00:00:00Z', { fixes: 'ex-other', a3: 'a3-x-1' });
  const lines = merge(4, '2026-10-14T05:00:00Z', { fixes: 'ex-third', a3: 'a3-x-2' });
  assert.match(lines.join('\n'), /every tool that takes a file assumed an https link was fixed in PRs 3, 4 within 48 h/);
});

test('R-22: a hand-edited ledger line is reported and the rows after it stop counting; the stop holds', () => {
  const root = makeProject();
  AN.append(root, { type: 'ci', result: 'red', sha: 'c195aa00', run: '195', at: '2026-10-09T00:00:00Z' }, 'delivery-lead');
  AN.append(root, { type: 'ci', result: 'green', sha: 'c196aa00', run: '196', at: '2026-10-10T01:00:00Z' }, 'delivery-lead');
  assert.equal(AN.ciState(root, {}).red, false);
  const file = path.join(root, '.delivery', 'andon', 'delivery-lead.ndjson');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"run":"195"', '"run":"196"'));
  const { problem } = AN.read(root);
  assert.match(problem, /breaks the andon chain delivery-lead\.ndjson/);
  const st = AN.ciState(root, {});
  assert.equal(st.red, true, 'the green row after the edit no longer counts');
  assert.deepEqual(AN.redFromRuns([{ workflowName: 'x', status: 'in_progress', conclusion: '' }]), [], 'a run in progress is not red');
});

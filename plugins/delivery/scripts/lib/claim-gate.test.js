// scripts/lib/claim-gate.test.js — a claim, a release and a close judged as a real role session has them (the settings
// prepare-role.js writes, the stub, the gate as its own process: testing/role-harness.js), one test per rule and per
// exemption. Each refusal has the nearby command that goes ahead. The last test runs the real bd where there is one.
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { harness, evIdOf } = require('../testing/role-harness.js');
const { makeProject, storyBead, memBd, STORY, SURFACES } = require('../testing/gate-fixture.js');
const { goalProject, ownerSets } = require('../testing/goal-fixture.js');
const G = require('./gates.js');
const CG = require('./claim-gate.js');
const RH = require('./role-hook.js');
const BD = require('./bd.js');
const Wn = require('./warnings.js');
const { reasonProblems } = require('./short-reason.js');

const ID = 'ex-vault-0n9-3';
const B1 = 'dev@pc/builder-1';
const B2 = 'dev@pc/builder-2';
const DM = 'delivery-lead';
const AGO = (h) => new Date(Date.now() - h * 3600e3).toISOString();
const story = (id, over = {}) => ({ id, title: `Story ${id}`, parent: 'ex-vault-ph1', labels: ['roadmap', 'phase-1', 'story'], ...over, metadata: { surface: 'S1', area: 'collection', ...(over.metadata || {}) } });
const bug = (id, metadata, over = {}) => ({ id, title: `Fix ${id}`, labels: ['bug'], ...over, metadata: { area: 'collection', ...metadata } });

// asked as the session's own hook answers; every refusal says in two short lines what holds it and what to do (R-46)
const asks = (h) => ({
  no: (inst, command, why) => {
    const r = h.bash(inst, command, { run: false });
    assert.deepEqual(r.by, ['role gate'], `${inst}: ${command}: ${r.deny}`);
    assert.match(r.deny, why, command);
    const said = r.deny.replace(/^role gate: /, '');
    if (inst !== DM) assert.deepEqual(reasonProblems(said), [], said);
    assert.equal(said.split('\n').length, 2, said);
  },
  yes: (inst, command) => assert.equal(h.bash(inst, command, { run: false }).deny, null, `${inst}: ${command}`),
});

// a child as bd create --parent makes it: its parent's labels copied, `story` with them
const childOf = (h, parent, title, more = '') => { const r = h.bash(DM, `bd create --parent ${parent} --title '${title}' --silent ${more}`); assert.equal(r.code, 0, r.deny || r.out); return r.out; };
// a failed run on main
const redRuns = () => [{ databaseId: 5, workflowName: 'nightly', event: 'push', status: 'completed', conclusion: 'failure', headSha: 'b'.repeat(40), createdAt: AGO(5), updatedAt: AGO(5), url: 'https://x/5' }];
// a shipped story whose reality check then fails stops its area
const stoppedBeads = (more) => ({ [ID]: storyBead({ metadata: { story: 'vault-0n9-3', authors: [{ actor: B1, role: 'builder' }] } }), 'ex-shipped': story('ex-shipped', { status: 'closed', labels: ['story', 'state-merged', 'state-deployed'], metadata: { merged_pr: '1', merged_sha: 'd4', deployed_sha: 'd4' } }), ...more });
const stopArea = (h) => {
  for (const c of [`${h.script('evidence.js')} state ${ID} deployed --sha d478aa11 --version v1`, `${h.script('reality-check.js')} plan ${ID}`]) { const r = h.bash(DM, c); assert.equal(r.code, 0, r.deny || r.out); }
  const f = path.join(h.root, '.delivery', 'evidence', 'artifacts', ID, 'v1.txt');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, 'v1');
  const r = h.bash('reality-checker', `${h.script('reality-check.js')} run-record ${ID} --criterion 1 --result fail --artifact ${f} --observed-version v1`);
  assert.equal(r.code, 0, r.deny || r.out);
  return evIdOf(r.out);
};
const pauseProject = (root, value) => {
  const t = goalProject();
  assert.ok(ownerSets(t, 'pause', value).ok);
  for (const f of fs.readdirSync(path.join(t.root, '.delivery'))) if (f !== 'team') fs.cpSync(path.join(t.root, '.delivery', f), path.join(root, '.delivery', f), { recursive: true });
};

// ---- a: the owner's pause, a stopped area, a red main ----

test('pause: nothing is started by anyone, a fix and a spike included; what is held already goes on, and the owner\'s resume lifts it', () => {
  const root = makeProject();
  const pause = (value) => pauseProject(root, value);
  const h = harness({ root, beads: { 'ex-a': story('ex-a'), 'ex-s': { id: 'ex-s', labels: ['spike'] }, 'ex-mine': story('ex-mine', { status: 'in_progress', assignee: B1 }) } });
  const { no, yes } = asks(h);
  yes('builder-1', 'bd update ex-a --claim');
  pause('paused');
  for (const c of ['bd update ex-a --claim', 'bd update ex-s --claim', 'bd update ex-gone --claim']) no('builder-1', c, /the owner's pause is in force.*\nStart nothing new until the owner resumes the work: `[^`]*goal\.js show`/);
  no(DM, `bd update ex-a --assignee ${B1}`, /the owner's pause is in force/);
  yes('builder-1', 'bd update ex-mine --claim');
  yes('builder-1', 'bd update ex-mine --status in_progress --assignee "$BEADS_ACTOR"');
  yes('builder-1', 'bd update ex-mine --status open');
  yes('builder-1', 'bd update ex-a --append-notes "waits"');
  pause('off');
  yes('builder-1', 'bd update ex-a --claim');
});

test('stopped area: new work there is refused at any depth; its repair, a spike, merged work, another area and a closed A3 are not', () => {
  const h = harness({ beads: {
    [ID]: storyBead({ metadata: { story: 'vault-0n9-3', authors: [{ actor: B1, role: 'builder' }] } }),
    'ex-next': story('ex-next'), 'ex-trade': story('ex-trade', { metadata: { area: 'trade' } }),
    'ex-task': { id: 'ex-task', parent: 'ex-next', labels: [] }, 'ex-deep': { id: 'ex-deep', parent: 'ex-task', labels: [] },
    'ex-own': { id: 'ex-own', parent: ID, labels: [] }, 'ex-own-deep': { id: 'ex-own-deep', parent: 'ex-own', labels: [] },
    'ex-spike': { id: 'ex-spike', parent: 'ex-next', labels: ['spike'] }, 'ex-docs': { id: 'ex-docs', parent: 'ex-next', labels: ['docs'] },
    'ex-other-bug': bug('ex-other-bug', {}), 'ex-merged': story('ex-merged', { labels: ['story', 'state-merged'], metadata: { merged_pr: '1', merged_sha: 'd4' } }) } });
  const { no, yes } = asks(h);
  const dm = (c) => { const r = h.bash(DM, c); assert.equal(r.code, 0, r.deny || r.out); return r.out; };
  const run = (result, version) => {
    const f = path.join(h.root, '.delivery', 'evidence', 'artifacts', ID, `${version}.txt`);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, version);
    const r = h.bash('reality-checker', `${h.script('reality-check.js')} run-record ${ID} --criterion 1 --result ${result} --artifact ${f} --observed-version ${version}`);
    assert.equal(r.code, 0, r.deny || r.out);
    return evIdOf(r.out);
  };
  const deploy = (sha, version) => { dm(`${h.script('evidence.js')} state ${ID} deployed --sha ${sha} --version ${version}`); dm(`${h.script('reality-check.js')} plan ${ID}`); };
  deploy('d478aa11', 'v1');
  yes('builder-2', 'bd update ex-next --claim');
  const ev = run('fail', 'v1');
  for (const id of ['ex-next', 'ex-task', 'ex-deep', 'ex-other-bug']) no('builder-2', `bd update ${id} --claim`, new RegExp(`claim of ${id} refused: area collection is stopped: ${ev} failed criterion 1.*\\nTake other work and message the Delivery Manager: ${id} cannot start, area collection is stopped`));
  no(DM, `bd update ex-next --assignee ${B2}`, /area collection is stopped[^\n]*\nRun `[^`]*andon\.js show`, then fix the failure \(a bug bead with fixes: ev-/);
  assert.equal(h.offered('ex-next'), false, 'the plan and the gate read the same stop');
  // its repair: the failed story's own work, a fix linked to the failed check, and work found under that fix
  dm(`bd create --id ex-fix --title 'Files do not arrive' --labels bug --metadata '{"fixes":"${ev}","area":"collection"}'`);
  h.setBead('ex-other-bug', (b) => { b.metadata.a3 = 'a3-none'; });
  const s = h.db(); s.issues['ex-fix-1'] = { ...s.issues['ex-task'], id: 'ex-fix-1', parent: 'ex-fix', metadata: { area: 'collection' } }; fs.writeFileSync(h.store, JSON.stringify(s));
  for (const id of ['ex-own', 'ex-own-deep', 'ex-fix', 'ex-fix-1', 'ex-spike', 'ex-docs', 'ex-trade', 'ex-merged']) yes('builder-2', `bd update ${id} --claim`);
  no('builder-2', 'bd update ex-other-bug --claim', /area collection is stopped/);
  // the way through is the plugin's own: a fix, a pass on its deploy, the A3 closed
  const a3 = /^(a3-[a-z0-9-]+):/.exec(dm(`${h.script('a3.js')} new --trigger andon:${ev} --problem 'Files dropped in plain chat did not arrive at all in the import.'`))[1];
  require('./reviews.js').append(h.root, '501', { type: 'merged', head: 'a'.repeat(40), beads: ['ex-fix'], at: new Date().toISOString() }, DM);
  deploy('e5550000', 'v2');
  const pass = run('pass', 'v2');
  no('builder-2', 'bd update ex-next --claim', /area collection is stopped/);
  dm(`${h.script('a3.js')} close ${a3} --fix ex-fix --proof ${pass} --cause 'The connector read only https links and plain chat hands it a local path.' --class 'Every tool that takes a file assumed an https link.' --countermeasure 'All file tools take both forms; a contract test feeds each a path.' --check 'The reality check on the deployed build passed for the criterion.'`);
  yes('builder-2', 'bd update ex-next --claim');
});

test('red main: only its fixes start, by the A3 or a linked fix; a check of shipped work goes to the Reality Checker; green lifts it', () => {
  const at = (h) => new Date(Date.now() - h * 3600e3).toISOString();
  const run = (conclusion, h) => ({ databaseId: h, workflowName: 'nightly', event: 'push', status: 'completed', conclusion, headSha: 'b'.repeat(40), createdAt: at(h), updatedAt: at(h), url: `https://x/${h}` });
  const h = harness({ runs: [run('failure', 5)], beads: { 'ex-a': story('ex-a'), 'ex-main': bug('ex-main', {}), 'ex-kid': { id: 'ex-kid', parent: 'ex-a', labels: [] }, 'ex-strategy': { id: 'ex-strategy', labels: ['strategy-review'] }, 'ex-chore': { id: 'ex-chore' }, 'ex-drill': { id: 'ex-drill', labels: ['outage-drill'], metadata: { area: 'collection' } }, 'ex-bug': bug('ex-bug', { fixes: 'ex-ship' }), 'ex-ship': story('ex-ship', { status: 'closed', labels: ['story', 'state-merged', 'state-deployed'], metadata: { merged_pr: '1', merged_sha: 'd4', deployed_sha: 'd4' } }),
    'ex-rc': { id: 'ex-rc', parent: 'ex-ship', labels: ['reality-check'], metadata: { reality_check_for: 'ex-ship' } } } });
  const { no, yes } = asks(h);
  no('builder-1', 'bd update ex-a --claim', /CI on example\/example main is red since[^\n]*\nTake other work and message the Delivery Manager: ex-a cannot start, the main build is red, so only fixes start/);
  no('builder-1', 'bd update ex-kid --claim', /is red since/);
  // what builds no product code goes on
  for (const [inst, id] of [['product-manager', 'ex-strategy'], [DM, 'ex-chore'], ['reality-checker', 'ex-drill']]) yes(inst, `bd update ${id} --claim`);
  no('product-manager', 'bd update ex-a --claim', /is red since/); // a story is building, whoever takes it
  no('builder-1', 'bd update ex-main --claim', /is red since/); // a label alone makes no fix: the Delivery Manager links it
  const a3 = /^(a3-[a-z0-9-]+):/.exec(h.bash(DM, `${h.script('a3.js')} new --trigger ci:main --problem 'The nightly build on main fails since the last merge.'`).out)[1];
  h.setBead('ex-main', (b) => { b.metadata.a3 = a3; });
  yes('builder-1', 'bd update ex-main --claim');
  yes('builder-1', 'bd update ex-bug --claim');
  yes('reality-checker', 'bd update ex-rc --claim');
  yes(DM, 'bd update ex-rc --assignee dev@pc/reality-checker');
  no('builder-1', 'bd update ex-rc --claim', /is red since/);
  h.setRuns([run('success', 1), run('failure', 5)]);
  yes('builder-1', 'bd update ex-a --claim');
});

// ---- b: not ready, changed, or on an assumption that does not stand ----

test('not ready: a story whose criteria changed since ready, whose surface is unknown, or with no planned check is refused; as agreed it is not', () => {
  const root = makeProject();
  const ready_hash = G.storyHash(G.parseStory(STORY));
  const h = harness({ root, beads: { [ID]: storyBead({ status: 'open', assignee: '', metadata: { ready_hash } }), 'ex-spike': { id: 'ex-spike', parent: ID, labels: ['spike'] }, 'ex-kid': { id: 'ex-kid', parent: ID, labels: [], metadata: { criterion: 9 } } } });
  const { no, yes } = asks(h);
  const claim = `bd update ${ID} --claim`;
  yes('builder-1', claim);
  yes('builder-1', 'bd update ex-kid --claim'); // a child naming a criterion its story lacks is the plan's to hold
  const file = path.join(root, '.delivery', 'stories', 'vault-0n9-3.md');
  fs.writeFileSync(file, STORY.replace('with the card count.', 'with the card count and the deck.'));
  no('builder-1', claim, /the agreed criteria changed since ready[^\n]*\nTake other work and message the Delivery Manager: ex-vault-0n9-3 cannot start until it is made ready again\.$/);
  no(DM, `node ready.js ${ID} --record && bd update ${ID} --assignee ${B1}`, /\nRun `[^`]*ready\.js[^\n]*\. Run it as a command of its own, then the claim\.$/);
  no(DM, `bd update ${ID} --assignee ${B1}`, /criteria changed since ready[^\n]*\nRun `[^`]*ready\.js[^`]* ex-vault-0n9-3 --record --owner-record <dec-\.\.\.>` once the change is agreed\.$/);
  yes('builder-1', 'bd update ex-spike --claim');
  yes('builder-1', `bd update ${ID} --append-notes "the criteria changed, waiting"`);
  h.setBead(ID, (b) => { b.status = 'in_progress'; b.assignee = B1; });
  yes('builder-1', claim); // its own already: nothing starts
  h.setBead(ID, (b) => { b.status = 'open'; b.assignee = ''; });
  fs.writeFileSync(file, STORY);
  h.setBead(ID, (b) => { b.metadata.surface = 'S9'; });
  fs.writeFileSync(file, STORY.replace('surface: S1', 'surface: S9'));
  no('builder-1', claim, /surface S9 is not in surface\.json/);
  fs.writeFileSync(file, STORY);
  h.setBead(ID, (b) => { b.metadata.surface = 'S1'; });
  fs.rmSync(path.join(root, '.delivery', 'reality-checks', `${ID}.json`));
  no('builder-1', claim, /no reality-check script is planned[^\n]*\n.*cannot start, its reality check has no planned script\.$/);
  no(DM, `bd update ${ID} --assignee ${B1}`, /\nRun `[^`]*reality-check\.js[^`]* plan ex-vault-0n9-3`/);
});

test('assumption: a story on one not yet observed is refused, and work under it; its spike is not', () => {
  const root = makeProject();
  fs.writeFileSync(path.join(root, '.delivery', 'initiatives', 'vault', 'assumptions.md'), `# Assumption register\n\n| Id | Statement | Kind | Criteria | Status | Evidence | Decision owner |\n| :-- | :-- | :-- | :-- | :-- | :-- | :-- |\n| A-8 | The host passes a dropped file as a link | external-host | vault-0n9-3#1 | assumed |  | DM |\n`);
  const h = harness({ root, beads: { [ID]: storyBead({ status: 'open', assignee: '', metadata: { story: 'vault-0n9-3' } }), 'ex-kid': { id: 'ex-kid', parent: ID, labels: [] }, 'ex-other': story('ex-other'), 'ex-vault-spike-a-8': { id: 'ex-vault-spike-a-8', labels: ['spike'], metadata: { assumption: 'A-8' } } } });
  const { no, yes } = asks(h);
  no('builder-1', `bd update ${ID} --claim`, /A-8[^\n]*\nTake other work and message the Delivery Manager: ex-vault-0n9-3 cannot start, it waits on spike ex-vault-spike-a-8/);
  no('builder-1', 'bd update ex-kid --claim', /claim of ex-kid refused: .*A-8/);
  assert.equal(h.offered(ID), false);
  for (const id of ['ex-vault-spike-a-8', 'ex-other']) yes('builder-1', `bd update ${id} --claim`);
});

test('assumption: the Product Manager\'s design change under the story goes on, a builder\'s work there does not', () => {
  const root = makeProject();
  fs.writeFileSync(path.join(root, '.delivery', 'initiatives', 'vault', 'assumptions.md'), `# Assumption register\n\n| Id | Statement | Kind | Criteria | Status | Evidence | Decision owner |\n| :-- | :-- | :-- | :-- | :-- | :-- | :-- |\n| A-8 | The host passes a dropped file as a link | external-host | vault-0n9-3#1 | assumed |  | DM |\n`);
  const h = harness({ root, runs: redRuns(), beads: { [ID]: storyBead({ status: 'open', assignee: '', metadata: { story: 'vault-0n9-3' } }), 'ex-bug': bug('ex-bug', {}, { parent: ID }) } });
  const { no, yes } = asks(h);
  const design = childOf(h, ID, 'Change the design');
  assert.ok(h.db().issues[design].labels.includes('story'), 'bd copies the parent\'s labels');
  yes('product-manager', `bd update ${design} --claim`);
  yes(DM, `bd update ${design} --assignee dev@pc/product-manager`);
  no('builder-1', `bd update ${design} --claim`, /A-8|is red since/);
  no('product-manager', 'bd update ex-bug --claim', /A-8|is red since/);
});

test('not ready: a script whose steps name no command is told the refine that names one', () => {
  const surfaces = JSON.parse(JSON.stringify(SURFACES));
  surfaces.surfaces.push({ id: 'S3', host: 'any', app: 'terminal', mode: 'command line', install_artifact: 'plugin', scriptable: true, command_line: true, size_budgets: {} });
  const root = makeProject({ surfaces, story: STORY.replace(/S1/g, 'S3'), checkScript: false });
  const h = harness({ root, beads: { [ID]: storyBead({ status: 'open', assignee: '', metadata: { surface: 'S3' } }) } });
  const { no, yes } = asks(h);
  const claim = `bd update ${ID} --claim`;
  assert.equal(h.bash(DM, `${h.script('reality-check.js')} plan ${ID}`).code, 0);
  no('builder-1', claim, /cannot start, the steps of its reality check name no command to run\.$/);
  for (const n of [1, 2]) {
    const deny = h.bash(DM, `bd update ${ID} --assignee ${B1}`, { run: false }).deny;
    const told = new RegExp(`\\nRun \`[^\`]*reality-check\\.js[^\`]* (refine ${ID} --criterion ${n} --step 1) --command '<the command>' --match '<what stdout shows>'\``).exec(deny);
    assert.ok(told, deny);
    const r = h.bash(DM, `${h.script('reality-check.js')} ${told[1]} --command 'vault import x.csv' --match 'imported'`);
    assert.equal(r.code, 0, r.deny || r.out);
  }
  yes('builder-1', claim);
});

// ---- started work under a stop, and two stops at once ----

test('stops together: with a red main and a stopped area each one\'s fix starts; nothing passes the owner\'s pause', () => {
  const h = harness({ runs: redRuns(), beads: stoppedBeads({ 'ex-next': story('ex-next') }) });
  const { no, yes } = asks(h);
  const ev = stopArea(h);
  const a3 = (trigger) => /^(a3-[a-z0-9-]+):/.exec(h.bash(DM, `${h.script('a3.js')} new --trigger ${trigger} --problem 'It fails since the last merge there, on every run.'`).out)[1];
  const add = (b) => { const s = h.db(); s.issues[b.id] = { ...s.issues['ex-next'], assignee: '', ...b }; fs.writeFileSync(h.store, JSON.stringify(s)); };
  const ids = [bug('ex-main-fix', { a3: a3('ci:main') }), bug('ex-area-fix', { fixes: ev }), bug('ex-area-work', { a3: a3(`andon:${ev}`) }), bug('ex-ship-fix', { fixes: 'ex-shipped' })];
  ids.push({ id: 'ex-sec', labels: ['security'], metadata: { area: 'collection', finding: '.delivery/reviews/x.md#F1' } });
  fs.mkdirSync(path.join(h.root, '.delivery', 'reviews'), { recursive: true });
  fs.writeFileSync(path.join(h.root, '.delivery', 'reviews', 'x.md'), 'F1 a key is logged');
  for (const b of ids) { add(b); yes('builder-2', `bd update ${b.id} --claim`); yes(DM, `bd update ${b.id} --assignee ${B2}`); }
  no('builder-2', 'bd update ex-next --claim', /area collection is stopped/);
  add(bug('ex-bare', { a3: 'a3-gone' }));
  no('builder-2', 'bd update ex-bare --claim', /area collection is stopped/);
  // an A3 that is closed lets nothing more through
  const AN = require('./andon.js');
  AN.append(h.root, { type: 'a3-open', trigger: 'flaky:t', by: DM, at: AGO(9) }, DM);
  const old = AN.openA3For(h.root, 'flaky:t').id;
  add(bug('ex-late', { a3: old }));
  yes('builder-2', 'bd update ex-late --claim');
  AN.append(h.root, { type: 'a3-close', a3: old, by: DM, at: AGO(8) }, DM);
  no('builder-2', 'bd update ex-late --claim', /area collection is stopped/);
  // work found under a fix, in the shape bd gives it
  const under = childOf(h, 'ex-shipped', 'Fix main', `--labels bug --metadata '{"a3":"${ids[0].metadata.a3}"}'`);
  assert.ok(h.db().issues[under].labels.includes('story'));
  for (const id of [under, childOf(h, under, 'Found while fixing'), childOf(h, 'ex-main-fix', 'Found too')]) yes('builder-2', `bd update ${id} --claim`);
  // a check of shipped work made by hand is still one, for the Reality Checker alone
  const check = childOf(h, 'ex-shipped', 'Check it again', '--labels reality-check');
  yes('reality-checker', `bd update ${check} --claim`);
  no('builder-2', `bd update ${check} --claim`, /area collection is stopped/);
  pauseProject(h.root, 'paused');
  for (const b of ids) no('builder-2', `bd update ${b.id} --claim`, /the owner's pause is in force/);
});

test('stopped area: with an area nobody named, what builds the product is held and a chore beside it is not', () => {
  const beads = stoppedBeads({ 'ex-next': story('ex-next'), 'ex-chore': { id: 'ex-chore', parent: 'ex-vault-ph1' }, 'ex-named': { id: 'ex-named', metadata: { area: 'ex-vault-ph1' } } });
  delete beads[ID].metadata.area;
  delete beads['ex-next'].metadata.area;
  const h = harness({ beads });
  const { no, yes } = asks(h);
  stopArea(h);
  no('builder-2', 'bd update ex-next --claim', /area ex-vault-ph1 is stopped/);
  no('builder-2', 'bd update ex-named --claim', /area ex-vault-ph1 is stopped/);
  yes('builder-2', 'bd update ex-chore --claim');
});

test('stopped area, red main: started work goes on and changes hands; under the owner\'s pause only what is held goes on', () => {
  const h = harness({ runs: redRuns(), beads: stoppedBeads({ 'ex-next': story('ex-next'), 'ex-going': story('ex-going', { status: 'in_progress', assignee: B1, updated_at: AGO(500) }), 'ex-waits': story('ex-waits', { status: 'blocked', assignee: B1 }) }) });
  const { no, yes } = asks(h);
  stopArea(h);
  const kid = childOf(h, 'ex-going', 'Part of it');
  const back = 'bd update ex-waits --status in_progress';
  yes(DM, `bd update ex-going --assignee ${B2}`);
  yes('builder-2', 'bd update ex-going --claim');
  yes('builder-1', back);
  yes(DM, back);
  no('builder-2', 'bd update ex-waits --claim', /area collection is stopped/);
  yes('builder-1', `bd update ${kid} --claim`);
  yes(DM, `bd update ${kid} --assignee ${B1}`);
  // that label makes it no story at its close either; the story above it still needs its evidence
  yes('builder-1', `bd close ${kid} --reason 'in PR 9'`);
  no('builder-2', 'bd close ex-going --reason x', /close of story ex-going refused/);
  no('builder-2', `bd update ${kid} --claim`, /area collection is stopped/);
  no('builder-1', `bd update ${childOf(h, 'ex-next', 'Part of new work')} --claim`, /area collection is stopped/);
  pauseProject(h.root, 'paused');
  yes('builder-1', 'bd update ex-going --claim');
  for (const [inst, c] of [[DM, `bd update ex-going --assignee ${B2}`], ['builder-1', back], ['builder-1', `bd update ${kid} --claim`]]) no(inst, c, /the owner's pause is in force/);
});

// ---- c: somebody else's live claim ----

test('live claim: taking, releasing, reassigning or closing another\'s is refused; the holder and the Delivery Manager may', () => {
  const h = harness({ beads: { 'ex-t': { id: 'ex-t', status: 'in_progress', assignee: B2, updated_at: AGO(0.5) }, 'ex-free': { id: 'ex-free' } } });
  const { no, yes } = asks(h);
  const live = /ex-t refused: builder-2 has it in progress and is live \(last move 3\d min ago\)\.\n.*message the Delivery Manager, who releases and reassigns claims/;
  const forms = ['bd update ex-t --claim', `bd update ex-t --status in_progress --assignee ${B1}`, 'bd assign ex-t builder-1', 'bd update ex-t --status open', 'bd update ex-t -sopen', 'bd update ex-t --assignee ""', 'bd assign ex-t ""', 'bd update ex-t --status=blocked', 'bd close ex-t --reason done',
    'bd done ex-t', 'bd update ex-t -s closed', 'bd duplicate ex-t --of ex-free', 'bd update ex-free ex-t --claim'];
  for (const c of forms) { no('builder-1', c, live); yes(DM, c); yes('builder-2', c); }
  yes(DM, 'bd update ex-t --status open --assignee "" && bd close ex-t --reason "cut"');
  yes(DM, 'bd update ex-t --claim');
  for (const inst of ['chief-of-staff', 'product-manager', 'reality-checker']) no(inst, 'bd update ex-t --status open', live);
  for (const c of ['bd update ex-t --append-notes "see PR 4"', 'bd update ex-t --status in_progress', 'bd show ex-t', 'bd update ex-free --claim']) yes('builder-1', c);
});

test('live claim: it is dead once neither the bead nor its holder\'s session moved within staleness_hours; a session that moved, waits or meets a usage limit keeps it', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const at = (h) => new Date(now - h * 3600e3).toISOString();
  const bead = (h, over = {}) => ({ id: 'x', status: 'in_progress', assignee: B2, updated_at: at(h), ...over });
  const s = (h, over = {}) => [{ instance: 'builder-2', lastActive: now - h * 3600e3, waitUntil: -Infinity, limit: null, ...over }];
  const of = (b, sessions = [], team = {}) => CG.liveClaim(b, { team, now, sessions });
  assert.deepEqual(of(bead(1)), { holder: 'builder-2', minutes: 60 });
  assert.equal(of(bead(3)), null, 'no session known, nothing moved');
  assert.equal(of(bead(3), s(3)), null);
  assert.deepEqual(of(bead(3), s(0.1)), { holder: 'builder-2', minutes: 6 });
  assert.ok(of(bead(3), s(3, { waitUntil: now + 60e3 })));
  const limit = (resets) => ({ limit: { at: at(3), resetsAt: resets } });
  assert.ok(of(bead(3), s(3, limit(at(-1)))));
  assert.equal(of(bead(3), s(3, limit(at(1)))), null, 'the limit has reset and it did not come back');
  assert.equal(of(bead(3), [{ ...s(0)[0], instance: 'builder-3' }]), null, 'another session\'s life is not its own');
  for (const over of [{ status: 'open' }, { status: 'closed' }, { assignee: '' }]) assert.equal(of(bead(0, over)), null);
  assert.equal(of(bead(-720)), null, 'a time far ahead of now is no move');
  assert.deepEqual(of(bead(-0.05)), { holder: 'builder-2', minutes: 0 }, 'a clock a little ahead is');
  assert.equal(of(bead(3), s(-720)), null);
  assert.equal(of(bead(3), [], { budget: { staleness_hours: 5 } }).holder, 'builder-2');
  assert.equal(of(bead(0), s(0, { waitUntil: now + 60e3 }), { budget: { staleness_hours: 0 } }), null, 'a configured 0: no claim is ever live');
});

test('live claim: the roster and the transcript of the real session files are what is read, and a dead one is released by any role', () => {
  const h = harness({ beads: { 'ex-t': { id: 'ex-t', status: 'in_progress', assignee: B2, updated_at: AGO(5) } } });
  const { no, yes } = asks(h);
  for (const c of ['bd update ex-t --status open', `bd update ex-t --assignee ${B1} --status in_progress`]) yes('builder-1', c);
  const log = path.join(h.root, 'builder-2.jsonl');
  fs.writeFileSync(log, '');
  require('./roster.js').writeRoster(h.root, { instances: { 'builder-2': { session_id: 's2', last_seen: AGO(5), transcript_path: log } } });
  no('progress-observer', 'bd update ex-t --status open', /builder-2 has it in progress and is live/);
  fs.utimesSync(log, new Date(AGO(5)), new Date(AGO(5)));
  yes('progress-observer', 'bd update ex-t --status open');
});

test('live claim: a dead one stays dead after somebody\'s note where its holder\'s session can be read; where it cannot, note and release go in one command', () => {
  const dead = (id) => ({ id, status: 'in_progress', assignee: B2, updated_at: AGO(5), started_at: AGO(9) });
  const h = harness({ beads: { 'ex-a': dead('ex-a'), 'ex-b': dead('ex-b'), 'ex-c': dead('ex-c'), 'ex-d': dead('ex-d') } });
  const { no, yes } = asks(h);
  const runs = (inst, c) => { const r = h.bash(inst, c); assert.equal(r.code, 0, r.deny || r.out); };
  // no session of the holder on this host: whose move the note was cannot be told
  runs('progress-observer', 'bd update ex-a --append-notes "2026-12-23: holder gone"');
  no('progress-observer', 'bd update ex-a --status open', /last move 0 min ago[^\n]*\n[^\n]*write the note in the release itself: bd update <id> --append-notes "<why>" --status open\./);
  // the command the refusal and the briefs name
  runs('progress-observer', 'bd update ex-b --append-notes "holder gone" --status open');
  assert.equal(h.db().issues['ex-b'].status, 'open');
  runs('product-manager', 'bd close ex-c --reason "stale: nobody works on it"');
  // the holder's session is on this host and quiet
  const log = path.join(h.root, 'builder-2.jsonl');
  fs.writeFileSync(log, '');
  fs.utimesSync(log, new Date(AGO(5)), new Date(AGO(5)));
  require('./roster.js').writeRoster(h.root, { instances: { 'builder-2': { session_id: 's2', last_seen: AGO(5), transcript_path: log } } });
  runs('progress-observer', 'bd update ex-d --append-notes "holder gone" && bd update ex-d --status open');
  yes('progress-observer', 'bd update ex-a --status open');
  // its own start of the work counts, with a transcript that has not moved yet
  h.setBead('ex-a', (b) => { b.started_at = AGO(0.1); });
  no('progress-observer', 'bd update ex-a --status open', /last move 6 min ago/);
});

test('live claim: the Delivery Manager releases and closes 39 dead claims in one line, live ones among them; any other role names them, and one live among them is refused', () => {
  const ids = Array.from({ length: 39 }, (_, i) => `ex-${i}`);
  const h = harness({ beads: Object.fromEntries(ids.map((id, i) => [id, { id, status: 'in_progress', assignee: B2, updated_at: AGO(i === 20 ? 0.5 : 500) }])) });
  const { no, yes } = asks(h);
  const loop = `for id in ${ids.join(' ')}; do bd update $id --append-notes "holder gone" --status open; done`;
  yes(DM, loop);
  yes(DM, ids.map((id) => `bd close ${id} --reason "superseded"`).join(' && '));
  no('progress-observer', loop, /cannot be read/);
  const all = (list) => `bd update ${list.join(' ')} --append-notes "holder gone" --status open`;
  no('progress-observer', all(ids), /release of ex-20 refused: builder-2 has it in progress/);
  yes('progress-observer', all(ids.filter((id) => id !== 'ex-20')));
  const r = h.bash(DM, loop);
  assert.equal(r.code, 0, r.deny || r.out);
  assert.ok(ids.every((id) => h.db().issues[id].status === 'open'));
});

test('many ids are read in one bd call, since one call for each would run out of time and let a live one go', () => {
  const root = makeProject();
  const ids = Array.from({ length: 39 }, (_, i) => `ex-${i}`);
  const store = memBd(ids.map((id, i) => ({ id, status: 'in_progress', assignee: B2, updated_at: AGO(i === 38 ? 0.5 : 500) })));
  const asked = [];
  const bd = { ...store, show: (id) => { asked.push(id); return store.show(id); } };
  const who = { root, team: JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'team', 'team.json'), 'utf8')), instance: 'builder-1', roleId: 'builder' };
  assert.match(CG.claimProblem([{ kind: 'release', ids }], who, { bd, sessions: [] }), /release of ex-38 refused/);
  assert.deepEqual(asked, []);
  // a list that fails leaves each to be read by itself, and what holds a claim is still read
  let lists = 0;
  const once = { ...memBd([storyBead({ status: 'open', assignee: '', metadata: { surface: 'S1', ready_hash: 'changed' } })]) };
  const first = { ...once, list: (o) => { if (!lists++) throw new Error('bd is busy'); return once.list(o); } };
  assert.match(CG.claimProblem([{ kind: 'claim', ids: [...ids.slice(0, 5), ID], to: CG.ME }], who, { bd: first, ghRuns: () => ({ unavailable: 'no gh' }), sessions: [] }) || '', /criteria changed/);
  assert.match(CG.claimProblem([{ kind: 'release', ids }], who, { bd: { ...bd, list: () => { throw new Error('bd is down'); } }, sessions: [] }), /release of ex-38 refused/);
});

// a tracker of the size of a real one, whose every call takes a second or more
const large = () => {
  const beads = { [ID]: storyBead({ status: 'open', assignee: '', metadata: { ready_hash: 'changed' } }), 'ex-un': storyBead({ id: 'ex-un', status: 'open', assignee: '', metadata: { answers: null } }), 'ex-last': storyBead({ id: 'ex-last' }), 'ex-vault-ph1': { id: 'ex-vault-ph1', labels: ['roadmap'], type: 'epic' } };
  for (let i = 0; i < 350; i++) { beads[`ex-s${i}`] = story(`ex-s${i}`, { status: i % 4 ? 'closed' : 'open', parent: `ex-p${i % 9}`, metadata: { area: 'other' } }); beads[`ex-k${i}`] = { id: `ex-k${i}`, labels: ['story'], parent: `ex-s${i}`, status: i % 4 ? 'closed' : 'open' }; }
  const h = harness({ beads });
  // the bead of every earlier stop is read before a hold can be told
  fs.writeFileSync(path.join(h.root, '.delivery', 'goal.json'), JSON.stringify({ version: 2, fields: { pause_triggers: Array.from({ length: 12 }, (_, i) => ({ value: 'paused', trigger: `andon:ev-ex-s${i}-1` })) }, history: [] }));
  const calls = path.join(h.root, 'calls.log');
  const slow = (ms, fn) => {
    fs.rmSync(calls, { force: true });
    Object.assign(process.env, { BD_FAKE_DELAY_MS: String(ms), BD_FAKE_CALLS: calls });
    try { return fn(); } finally { delete process.env.BD_FAKE_DELAY_MS; delete process.env.BD_FAKE_CALLS; }
  };
  return { h, slow, calls: () => fs.readFileSync(calls, 'utf8').trim().split('\n') };
};
test('a slow bd with 700 items: the claim, the start and a close of many are still refused, each on one reading', () => {
  const { h, slow, calls } = large();
  const kids = Array.from({ length: 20 }, (_, i) => `ex-k${i * 4}`).join(' ');
  for (const [inst, c, why] of [['builder-1', `bd update ${ID} --claim`, /criteria changed/], ['builder-1', 'bd update ex-un --claim', /lacks an answer/], [DM, `bd assign ${ID} ${B1}`, /criteria changed/], ['builder-1', `bd close ${kids} ex-last`, /close of story ex-last refused/]]) {
    assert.match(slow(1200, () => h.bash(inst, c, { run: false })).deny || '', why, c);
    assert.deepEqual(calls(), ['list --json --limit 0 --all'], c);
  }
  // a bead that is gone is asked for by itself, however many there are
  const goal = path.join(h.root, '.delivery', 'goal.json');
  fs.writeFileSync(goal, fs.readFileSync(goal, 'utf8').replaceAll('ev-ex-s', 'ev-ex-gone'));
  slow(0, () => asks(h).no('builder-1', `bd update ${ID} --claim`, /criteria changed/));
  assert.equal(calls().length, 13);
  // one bead alone is still released on reading it alone
  slow(0, () => asks(h).yes('builder-1', 'bd update ex-s4 --status open'));
  assert.deepEqual(calls(), ['show ex-s4 --json']);
});

test('a bd too slow for the check: the claim goes ahead, the builder is told in one line, and the plan and the team status show it', async () => {
  const { h, slow } = large();
  const r = slow(30000, () => h.bash('builder-1', `bd update ${ID} --claim`, { run: false }));
  assert.equal(r.deny, null);
  assert.equal(r.told, `Not checked, since it could not be read in time: ${ID}: whether another session has it, or something holds it. It goes ahead, and the Delivery Manager's plan lists it.`);
  const shown = new RegExp(`^Went ahead unchecked: 1 \\(look at each, then warnings\\.js ack <id> --reason '\\.\\.\\.'\\)\\n- w-builder-1-\\S+ builder-1 went ahead unchecked, since it could not be read in time: ${ID}: whether`, 'm');
  assert.match(h.bash(DM, `${h.script('plan.js')} select`).out, shown);
  const T = require('../team-status.js');
  assert.match(T.renderStatus(T.teamStatus(h.root, { storyBeads: () => [] }), h.root), shown);
  const [w] = Wn.list(h.root).filter((x) => x.kind === Wn.UNCHECKED);
  assert.equal(w.bead, ID);
  assert.equal(h.bash(DM, `${h.script('warnings.js')} ack ${w.id} --reason 'ready and free'`).code, 0);
  assert.doesNotMatch(h.bash(DM, `${h.script('plan.js')} select`).out, /unchecked/);
});

test('a short id is the bead bd takes it for, however many stand before it; one that fits several is said to be unchecked', () => {
  const chore = (id) => ({ id, title: id, labels: ['chore'], status: 'open', type: 'bug' });
  const list = [{ id: 'ex-vault-ph1', type: 'epic' }, chore('ex-702'), chore('ex-702.1'), chore('ex-l1.6'), chore('ex-l1.3.4'), storyBead({ id: 'ex-8yno.5', status: 'open', assignee: '', metadata: { ready_hash: 'changed' } }), chore('ex-8yno.51'), chore('ex-8yno'), storyBead({ id: 'ex-q8z7', status: 'open', assignee: '', metadata: { ready_hash: 'changed' } })];
  const h = harness({ beads: Object.fromEntries(list.map((b) => [b.id, b])) });
  const calls = path.join(h.root, 'calls.log');
  const ask = (c) => { fs.rmSync(calls, { force: true }); process.env.BD_FAKE_CALLS = calls; try { return h.bash('builder-1', c, { run: false }); } finally { delete process.env.BD_FAKE_CALLS; } };
  const lookups = () => fs.readFileSync(calls, 'utf8').split('\n').filter((l) => l.startsWith('show')).length;
  for (const [verb, end, why] of [['close', '', /close of story 8yno\.5 refused/], ['update', ' --claim', /claim of 8yno\.5 refused: the agreed criteria changed/]]) {
    assert.match(ask(`bd ${verb} 702.1 l1.6 l1.3.4 8yno.5${end}`).deny || '', why);
    assert.equal(lookups(), 0, 'each is in the list under its whole id');
    assert.match(ask(`bd ${verb} made-1 made-2 made-3 8yno.5${end}`).deny || '', why);
    assert.match(ask(`bd ${verb} made-1 made-2 made-3 made-4 q8${end}`).deny || '', /q8 refused/, 'a part of one id, which only bd can place');
    const r = ask(`bd ${verb} yno${end}`);
    assert.equal(r.deny, null);
    assert.match(r.told, /^Not checked, since Error fetching yno: ambiguous ID "yno" matches 3 issues: [^\n]*: yno: whether [^\n]* It goes ahead/);
    assert.match(ask(`bd ${verb} yno 8yno.5${end}`).deny || '', why, 'and hides nothing of the next');
  }
});
test('a short id that the list alone cannot place is left to bd', () => {
  const T = (ids, answer) => { const asked = []; const s = BD.timedBd({ list: () => ids.map((id) => ({ id })), show: (id) => { asked.push(id); return answer; } }, Date.now() + 9000); s.preload(); return { s, asked }; };
  // two projects in one tracker: which prefix is bd's own is its to say
  const two = T(['old-1', 'old-2', 'old-702', 'ex-702'], { id: 'ex-702' });
  assert.equal(two.s.show('702').id, 'ex-702');
  assert.deepEqual(two.asked, ['702']);
  // nor is `2` taken for old-2 because most ids begin so: bd may close another bead than the one judged here
  two.s.show('2');
  assert.deepEqual(two.asked, ['702', '2']);
  const one = T(['ex-1', 'ex-2', 'old-702'], null);
  assert.equal(one.s.show('702'), null);
  for (const id of ['a', 'b', 'c', 'd']) one.s.show(id);
  assert.deepEqual(one.asked, ['702', 'a', 'b', 'c', 'd'], 'and never taken for gone unasked');
});

test('where most ids have a prefix that is not the tracker\'s own, a short id is judged as the bead bd acts on', () => {
  const list = ['zz-1', 'zz-2', 'zz-3', 'zz-4', 'zz-5', 'zz-area-1', 'or-9'].map((id) => ({ id, title: id, labels: ['chore'], status: 'open', type: 'bug' }));
  list.push(storyBead({ id: 'or-area-12', status: 'open', assignee: '', metadata: { ready_hash: 'changed' } }), { id: 'ex-vault-ph1', type: 'epic' });
  const h = harness({ beads: Object.fromEntries(list.map((b) => [b.id, b])) });
  fs.writeFileSync(h.store, JSON.stringify({ ...h.db(), prefix: 'or' }));
  const ask = (c) => h.bash('builder-1', c, { run: false }).deny;
  assert.match(ask('bd close area-1') || '', /close of story area-1 refused/);
  assert.match(ask('bd update area-1 --claim') || '', /claim of area-1 refused: the agreed criteria changed/);
  assert.equal(ask('bd close zz-area-1'), null, 'the whole id is the other bead');
});

test('what could not be read is named: the rest of the tracker, GitHub alone, or another session of a release', () => {
  const root = makeProject();
  const who = { root, team: JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'team', 'team.json'), 'utf8')), instance: 'builder-1', roleId: 'builder' };
  who.team.product_github = 'example/example';
  const G1 = storyBead({ status: 'open', assignee: '', metadata: { ready_hash: G.storyHash(G.parseStory(STORY)) } });
  const good = memBd([G1, { id: 'ex-vault-ph1', labels: ['roadmap'] }]);
  const down = () => { throw new Error('bd is down'); };
  const notes = (kind, bd, unavailable = 'no gh') => { const n = []; assert.equal(CG.claimProblem([{ kind, ids: [ID], to: CG.ME }], who, { bd, notes: n, sessions: [], ghRuns: () => ({ unavailable }), readReds: () => ({ prs: [] }) }), null); return n; };
  const github = (why) => ['whether the main build is red', 'whether a pull request of yours is red'].map((unchecked) => ({ id: ID, unchecked, why }));
  assert.deepEqual(notes('claim', good), github('GitHub gave no answer (no gh)'));
  assert.deepEqual(notes('claim', { ...good, list: down }), [{ id: ID, unchecked: 'whether a stop, a red main, changed criteria or a missing answer holds it', why: 'bd is down' }]);
  assert.deepEqual(notes('claim', good, 'spawnSync gh ETIMEDOUT'), github(null));
  assert.deepEqual(notes('release', { show: down, list: down }), [{ id: ID, unchecked: 'whether another session has it', why: 'bd is down' }]);
  const late = () => { throw Object.assign(new Error('spawnSync bd ETIMEDOUT'), { code: 'ETIMEDOUT' }); };
  assert.equal(notes('release', { show: late, list: late })[0].why, null);
  // what the Delivery Manager recorded of the build stands in for GitHub
  require('./andon.js').append(root, { type: 'ci', result: 'green', sha: 'd478aa11' }, DM);
  assert.deepEqual(notes('claim', good), []);
});
test('GitHub that refuses at once is said in the same line as one that is slow, and bd in its own words', () => {
  const h = harness({ runs: [], beads: { 'ex-1': { id: 'ex-1', type: 'bug' } } });
  const f = path.join(h.root, 'gh-store.json');
  fs.rmSync(f);
  assert.match(h.bash('builder-1', 'bd update ex-1 --claim', { run: false }).told || '', /^Not checked, since GitHub gave no answer \([^\n]+\): ex-1: whether the main build is red; ex-1: whether a pull request of yours is red\. It goes ahead, and the Delivery Manager's plan lists it\.$/);
  fs.writeFileSync(h.store, '{ broken');
  const told = h.bash('builder-1', 'bd update ex-1 --claim', { run: false }).told;
  assert.match(told, /^Not checked, since [^\n]*(?:JSON|SyntaxError)[^\n]*: ex-1: whether another session has it/);
  assert.doesNotMatch(told, /in time/);
});

// ---- the command line ----

test('the claim is found however it is written, and ids that are not written out are refused', () => {
  const h = harness({ beads: { 'ex-t': { id: 'ex-t', status: 'in_progress', assignee: B2, updated_at: AGO(0) }, 'ex-1': { id: 'ex-1' } } });
  const { no } = asks(h);
  for (const c of ['git status && bd update ex-t --claim', 'bd update ex-1 --claim; bd update ex-t --claim', 'BEADS_ACTOR=x bd update ex-t --claim', `env BEADS_ACTOR=${B2} bd update ex-t --claim`, 'bash -c "bd update ex-t --claim"', 'bd --json update --claim ex-t',
    'bd update --claim ex-1 ex-t', 'bd -q update ex-t --notes "$N" --claim', 'timeout 5 /usr/bin/bd update ex-t --claim', '(cd /x && bd update ex-t --claim)', "cat > n <<'X'\nit's\nX\nbd update ex-t --claim", 'bd update ex-t \\\n  --claim', 'bd update ex-t -aqbuilder-1', 'bd update ex-t --claim=true', 'bd update ex-t --assignee "$BEADS_ACTOR"']) no('builder-1', c, /builder-2 has it in progress/);
  for (const c of ['bd update "$ID" --claim', 'for i in ex-1; do bd update $i --claim; done', 'echo ex-1 | xargs bd update --claim', 'bd update --claim', 'bd ready --claim', 'bd close ex-1 --claim-next', 'bd update "$ID" --status open']) no('builder-1', c, /cannot be read[^\n]*\nWrite the bead ids out in the command \(bd update <id> <id> --claim\)/);
});

const ORDINARY = ['bd show ex-t', 'bd ready', 'bd ready --label story --json', 'bd list --status in_progress', 'bd list --assignee "$BEADS_ACTOR" --status in_progress', 'bd update ex-t --append-notes "claimed by builder-2; run bd update ex-1 --claim later"', 'echo "bd update ex-t --claim"',
  "git commit -m 'bd update ex-t --claim is refused now'", 'grep -rn "bd update ex-t --claim" docs', "cat > n.md <<'X'\nbd update ex-t --claim\nX", "gh pr create --title x --body \"$(cat <<'EOF'\n`bd update ex-t --claim`\nEOF\n)\"", 'bd update --help', 'bd update ex-t --claim --help', 'bd update ex-t --claim=false', 'npm test # bd update ex-t --claim',
  'bd create --title x --parent ex-t --silent', 'bd comments add ex-t "assign it"', 'bd update ex-1 --priority 1 --title "claim"', 'bd update ex-1 --claim', 'bd update ex-1 --claim --json', 'bd close ex-1 --reason "done"', 'bd update ex-gone --claim', 'git status -s', 'ls -las', 'node scripts/plan.js select'];
test('ordinary commands are let through, words about a claim included', () => {
  const h = harness({ beads: { 'ex-t': { id: 'ex-t', status: 'in_progress', assignee: B2, updated_at: AGO(0) }, 'ex-1': { id: 'ex-1' } } });
  const { yes } = asks(h);
  for (const c of ORDINARY) yes('builder-1', c);
});

test('a command that is no claim never starts the gate', () => {
  const starts = (c) => RH.gated(RH.flat(c));
  for (const c of ['bd show ex-t', 'bd ready', 'bd list --status in_progress --assignee x', 'bd update ex-t --append-notes "all well"', 'bd update ex-1 --priority 1', 'git status -s', 'npm test', 'ls -las']) assert.equal(starts(c), null, c);
  for (const c of ['bd update x --claim', 'bd update x -s open', 'bd update x -sopen', 'bd update x -qa me', 'bd update x --status=open', 'bd "update" x \\\n --assignee y', 'bd assign x y', 'bd ready --claim']) assert.equal(starts(c), 'claim', c);
  assert.ok(CG.BUDGET_MS < RH.LIMIT_MS.claim && RH.LIMIT_MS.claim < RH.TIMEOUT.pre * 1000, 'the check answers before the stub ends it, and the stub before Claude Code does');
});

// ---- when the facts cannot be read ----

test('a bd that fails, hangs or answers half lets the claim go ahead within its time limit; a pause still holds', () => {
  const root = makeProject();
  const who = { root, team: JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'team', 'team.json'), 'utf8')), instance: 'builder-1', roleId: 'builder' };
  const claim = [{ kind: 'claim', ids: [ID], to: CG.ME }];
  const bead = storyBead({ status: 'open', assignee: '', metadata: { surface: 'S1', ready_hash: 'changed' } });
  const ghRuns = () => ({ unavailable: 'no gh' });
  const ask = (bd, over = {}) => CG.claimProblem(claim, who, { bd, ghRuns, ...over });
  const good = memBd([bead]);
  assert.match(ask(good), /criteria changed/);
  const down = () => { throw new Error('bd is down'); };
  assert.equal(ask({ show: down, list: down }), null);
  assert.equal(ask({ ...good, list: down }), null, 'the bead reads, the stories do not');
  assert.equal(ask({ ...good, show: (id) => (id === ID ? good.show(id) : down()) }), null, 'its parent does not read: what holds it may be its repair');
  assert.equal(ask(good, { started: Date.now() - CG.BUDGET_MS }), null, 'no time left');
  // a bd that hangs, as a program
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'slow-bd-'));
  fs.writeFileSync(path.join(bin, 'bd'), '#!/bin/sh\nexec sleep 60\n', { mode: 0o755 });
  const was = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${was}`;
  const t = Date.now();
  try { assert.equal(ask(undefined), null); } finally { process.env.PATH = was; }
  assert.ok(Date.now() - t < CG.BUDGET_MS + 1000, `${Date.now() - t} ms`);
  fs.writeFileSync(path.join(root, '.delivery', 'goal.json'), '{ not json');
  assert.match(ask({ show: down, list: down }), /the owner's pause cannot be read/);
});

// ---- the real bd ----

const realBd = (process.env.PATH || '').split(path.delimiter).map((d) => path.join(d, 'bd')).find((f) => fs.existsSync(f) && !f.startsWith(path.join(__dirname, '..', 'testing')));
test('the real bd: its own answers give the same refusals, and a claim that is let through is made', { skip: realBd ? false : 'no bd on this machine' }, () => {
  const root = makeProject();
  const h = harness({ root });
  const env = { ...process.env, PATH: `${path.dirname(realBd)}${path.delimiter}${process.env.PATH}`, BEADS_DIR: path.join(root, '.beads'), HOME: path.join(root, 'home') }; // bd keeps files of its own in the home
  // the real bd stamps the real time, so its hook reads the real clock too, whatever clock the suite runs on
  delete env.TEST_CLOCK_OFFSET_MS;
  const bd = (...args) => { const r = spawnSync(realBd, args, { cwd: root, env, encoding: 'utf8' }); assert.equal(r.status, 0, `bd ${args.join(' ')}: ${r.stderr}`); return r.stdout; };
  fs.mkdirSync(env.HOME);
  spawnSync('git', ['init', '-q'], { cwd: root });
  bd('init', '--prefix', 'ex', '--skip-agents', '--skip-hooks');
  const add = (id, labels, metadata, ...more) => bd('create', '--id', id, '--title', id, '--silent', ...(labels ? ['--labels', labels] : []), '--metadata', JSON.stringify(metadata || {}), ...more);
  add(ID, 'story', { ...storyBead().metadata, ready_hash: 'changed' });
  add('ex-t'); add('ex-free'); add('ex-spike', 'spike');
  bd('update', 'ex-t', '--status', 'in_progress', '--assignee', B2);
  bd('update', 'ex-spike', '--parent', ID);
  // the session's hook as Claude Code runs it, with the real bd first on its path
  const settings = h.settings('builder-1');
  assert.equal(RH.ensureStub(root, path.join(__dirname, '..', '..')), null);
  const hook = settings.hooks.PreToolUse[0].hooks[0];
  const ask = (command) => {
    const r = require('../testing/fake-procs.js').spawnInSession(h.roleDir('builder-1'), hook.command, hook.args, { env, input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }) });
    return (r.stdout && JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason) || null;
  };
  // one list serves every bead, so it has to hold what `bd show` holds of each
  const real = BD.makeBd({ cwd: root, env });
  const kept = (b) => ['id', 'title', 'type', 'status', 'assignee', 'parent', 'labels', 'metadata', 'description', 'acceptance_criteria', 'updated_at', 'started_at'].map((k) => b[k]);
  for (const b of real.list({ all: true })) assert.deepEqual(kept(b), kept(real.show(b.id)), b.id);
  assert.match(ask(`bd update ${ID} --claim`), /the agreed criteria changed since ready/);
  assert.match(ask(`bd update no-1 no-2 no-3 no-4 ${ID.slice(3)} --claim`) || '', /claim of vault-0n9-3 refused: the agreed criteria changed/, 'its short id');
  for (const c of ['bd update ex-t --claim', 'bd update ex-t --status open', 'bd close ex-t', `bd assign ex-t ${B1}`]) assert.match(ask(c) || '', /builder-2 has it in progress and is live \(last move 0 min ago\)/, c);
  for (const id of ['ex-free', 'ex-spike', 'ex-gone']) assert.equal(ask(`bd update ${id} --claim`), null, id);
  spawnSync(realBd, ['update', 'ex-free', '--claim'], { cwd: root, env: { ...env, BEADS_ACTOR: B1 } });
  assert.equal(JSON.parse(bd('show', 'ex-free', '--json'))[0].assignee, B1);
  assert.equal(ask('bd update ex-free --claim'), null, 'the holder again');
  fs.renameSync(path.join(root, '.beads'), path.join(root, 'gone'));
  assert.equal(ask(`bd update ${ID} --claim`), null, 'no store: the claim goes ahead');
});

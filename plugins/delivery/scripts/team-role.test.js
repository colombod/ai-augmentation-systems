// scripts/team-role.test.js — run through scripts/testing/run-tests.js
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { addRole, setCap } = require('./team-role.js');
const R = require('./lib/operator-records.js');
const { COS } = require('./testing/goal-fixture.js');

const MANIFEST_FIXTURE = path.join(__dirname, 'testing', 'manifest');
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'team-role-'));
  const git = (...a) => execFileSync('git', a, { cwd: root, stdio: 'pipe' }).toString();
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  fs.copyFileSync(path.join(MANIFEST_FIXTURE, 'team.json'), path.join(root, '.delivery', 'team', 'team.json'));
  fs.copyFileSync(path.join(MANIFEST_FIXTURE, 'hosts.json'), path.join(root, '.delivery', 'team', 'hosts.json'));
  git('add', '-A'); git('commit', '-q', '-m', 'init');
  return { root, git, team: () => JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'team', 'team.json'), 'utf8')) };
}

// dec-chief-of-staff-000177: team.json changes through a validating command, never a free-form edit
test('team-role add: adds a shipped role on the main host with its default model, validated and committed', () => {
  const p = project();
  const before = p.team().roles.length;
  const dry = addRole(p.root, 'tech-writer', { dryRun: true });
  assert.equal(dry.code, 0, dry.out);
  assert.equal(p.team().roles.length, before, 'a dry run writes nothing');
  const r = addRole(p.root, 'tech-writer');
  assert.equal(r.code, 0, r.out);
  const added = p.team().roles.find((x) => x.id === 'tech-writer');
  const hosts = p.team().roles.filter((x) => x.id !== 'tech-writer').map((x) => x.host);
  const main = hosts.sort((a, b) => hosts.filter((h) => h === b).length - hosts.filter((h) => h === a).length)[0];
  assert.deepEqual(added, { id: 'tech-writer', brief: 'delivery/tech-writer', host: main, model: 'sonnet' });
  assert.match(p.git('log', '-1', '--format=%s'), /team: add the tech-writer role/);
  assert.equal(p.git('status', '--porcelain').trim(), '', 'the change is committed');
});

test('team-role add: refuses an unknown role, a duplicate, a bad model and an unknown host, writing nothing', () => {
  const p = project();
  const text = () => fs.readFileSync(path.join(p.root, '.delivery', 'team', 'team.json'), 'utf8');
  const before = text();
  assert.match(addRole(p.root, 'astronaut').out, /not a role this plugin ships/);
  assert.match(addRole(p.root, 'chief-of-staff').out, /already on the team/);
  assert.match(addRole(p.root, 'tech-writer', { model: 'gpt' }).out, /--model must be one of/);
  const bad = addRole(p.root, 'tech-writer', { host: 'nowhere' });
  assert.equal(bad.code, 1);
  assert.match(bad.out, /host: unknown host "nowhere"; valid hosts: pc, buildbox, cloud/);
  assert.equal(text(), before);
});

const rewrite = (p, f) => {
  const file = path.join(p.root, '.delivery', 'team', 'team.json');
  fs.writeFileSync(file, `${JSON.stringify(f(JSON.parse(fs.readFileSync(file, 'utf8'))), null, 2)}\n`);
  p.git('commit', '-q', '-am', 'fixture');
};

// Copilot on #118 (4437630094): delivery-manager is typed for delivery-lead wherever a role id is typed
test('team-role add: delivery-manager is the Delivery Manager\'s id, delivery-lead', () => {
  const p = project();
  assert.match(addRole(p.root, 'delivery-manager').out, /delivery-lead is already on the team/);
  rewrite(p, (t) => ({ ...t, roles: t.roles.filter((r) => r.id !== 'delivery-lead') }));
  const r = addRole(p.root, 'delivery-manager');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(p.team().roles.find((x) => x.id === 'delivery-lead'), { id: 'delivery-lead', brief: 'delivery/delivery-lead', host: 'pc', model: 'sonnet' });
  assert.equal(p.team().roles.some((x) => x.id === 'delivery-manager'), false);
});

// Copilot on #118 (4437630106): a retired role does not run, so its host does not vote
test('team-role add: the default host is the one most active roles run on; retired roles do not vote', () => {
  const p = project();
  // every active role moved to buildbox; eight retired roles left on pc outnumber them
  rewrite(p, (t) => ({ ...t, roles: [...t.roles.map((r) => ({ ...r, host: 'buildbox' })),
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ id: `old-${n}`, brief: `project/old-${n}`, host: 'pc', model: 'sonnet', retired: true }))] }));
  const r = addRole(p.root, 'tech-writer');
  assert.equal(r.code, 0, r.out);
  assert.equal(p.team().roles.find((x) => x.id === 'tech-writer').host, 'buildbox');
});

// Copilot on #118 (4437630064): in a role session the roster change goes to the role's own clone, which
// it then publishes; the shared checkout DELIVERY_PROJECT_ROOT names is never written
test('team-role add: from a role directory it commits in the role\'s clone, not the shared checkout', () => {
  const p = project();
  const roleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-role-staffing-'));
  fs.writeFileSync(path.join(roleDir, '.delivery-role.json'), JSON.stringify({ role: 'staffing', instance: 'staffing', project_root: p.root }));
  execFileSync('git', ['clone', '-q', p.root, path.join(roleDir, 'project')], { stdio: 'pipe' });
  const clone = (...a) => execFileSync('git', ['-C', path.join(roleDir, 'project'), ...a], { stdio: 'pipe' }).toString();
  clone('config', 'user.email', 't@t'); clone('config', 'user.name', 't');
  const shared = fs.readFileSync(path.join(p.root, '.delivery', 'team', 'team.json'), 'utf8');
  const env = { ...process.env, DELIVERY_PROJECT_ROOT: p.root };
  const r = spawnSync(process.execPath, [path.join(__dirname, 'team-role.js'), 'add', 'tech-writer'], { cwd: roleDir, env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /committed in your clone/);
  assert.match(r.stdout, /push origin HEAD:staffing\/add-tech-writer/);
  assert.equal(fs.readFileSync(path.join(p.root, '.delivery', 'team', 'team.json'), 'utf8'), shared, 'the shared checkout is untouched');
  assert.equal(p.git('status', '--porcelain').trim(), '');
  const mine = JSON.parse(fs.readFileSync(path.join(roleDir, 'project', '.delivery', 'team', 'team.json'), 'utf8'));
  assert.ok(mine.roles.some((x) => x.id === 'tech-writer'));
  assert.match(clone('log', '-1', '--format=%s'), /team: add the tech-writer role/);
  assert.equal(clone('status', '--porcelain').trim(), '', 'committed in the clone');
  // --project still names a checkout explicitly (the operator's own)
  const q = project();
  const r2 = spawnSync(process.execPath, [path.join(__dirname, 'team-role.js'), 'add', 'tech-writer', '--project', q.root], { cwd: roleDir, env, encoding: 'utf8' });
  assert.equal(r2.status, 0, r2.stderr);
  assert.ok(q.team().roles.some((x) => x.id === 'tech-writer'));
});

// rv-129 finding 1: the command line's exit status is the contract scripts and sessions read, so an
// unknown role must fail as a process, not only as a returned code
const CLI = path.join(__dirname, 'team-role.js');
// a lower builder count reads the tracker and GitHub: the fakes, each over a store beside the project
const TESTING = path.join(__dirname, 'testing');
const fakeStore = (root, name) => `${root}-${name}.json`;
const fakes = (root) => ({ ...process.env, PATH: `${TESTING}${path.delimiter}${process.env.PATH}`, BD_FAKE_STORE: fakeStore(root, 'bd'), GH_FAKE_STORE: fakeStore(root, 'gh') });
const cli = (root, ...args) => spawnSync(process.execPath, [CLI, ...args, '--project', root], { encoding: 'utf8', env: fakes(root) });
test('team-role add: an unknown role fails with exit 1 and says why on stderr', () => {
  const p = project();
  assert.equal(addRole(p.root, 'astronaut').code, 1);
  const r = cli(p.root, 'add', 'astronaut');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /astronaut is not a role this plugin ships/);
  assert.equal(r.stdout, '');
  const u = spawnSync(process.execPath, [CLI, 'delete', 'builder'], { encoding: 'utf8' });
  assert.equal(u.status, 2);
  assert.match(u.stderr, /usage: team-role.js add/);
});

// the manifest's path as git prints it
const TEAM_GIT = path.posix.join('.delivery', 'team', 'team.json');
const lastCommit = (p) => p.git('show', '--name-only', '--format=%s', 'HEAD').trim().split('\n').filter(Boolean);

// the builders are one entry with a count, kept within budget.builders_cap (lib/manifest.js)
test('team-role add builder --count: sets the builders\' count within the cap and commits team.json alone', () => {
  const p = project();
  rewrite(p, (t) => ({ ...t, roles: t.roles.map((r) => (r.id === 'builder' ? { ...r, count: 1 } : r)) }));
  const head = p.git('rev-parse', 'HEAD');
  const dry = cli(p.root, 'add', 'builder', '--count', '3', '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /would set builder count to 3/);
  assert.equal(p.git('rev-parse', 'HEAD'), head, 'a dry run commits nothing');
  assert.equal(p.team().roles.find((r) => r.id === 'builder').count, 1, 'a dry run writes nothing');
  const r = cli(p.root, 'add', 'builder', '--count', '3');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /set builder count to 3 \(instances: builder, builder-2, builder-3\); committed/);
  const b = p.team().roles.filter((x) => x.id === 'builder');
  assert.equal(b.length, 1, 'still one builder entry');
  assert.equal(b[0].count, undefined, 'the command writes instances, never a count');
  assert.deepEqual(b[0].instances, [{ id: 'builder' }, { id: 'builder-2' }, { id: 'builder-3' }], 'the live builder keeps its name');
  assert.equal(b[0].host, 'pc', 'the entry keeps its host');
  assert.deepEqual(lastCommit(p), ['team: 3 builders (team-role.js)', TEAM_GIT]);
  assert.equal(p.git('status', '--porcelain').trim(), '');
});

test('team-role add builder --count: refuses above builders_cap, naming it, and every malformed count', () => {
  const p = project();
  const text = () => fs.readFileSync(path.join(p.root, '.delivery', 'team', 'team.json'), 'utf8');
  const before = text();
  const head = p.git('rev-parse', 'HEAD');
  const over = cli(p.root, 'add', 'builder', '--count', '4');
  assert.equal(over.status, 1);
  assert.match(over.stderr, /4 builders is above builders_cap 3/);
  assert.match(over.stderr, /set-cap builders 4 --record <dec-id>; a raise needs the owner's Yes in a question box to the logged question "Do you want the team to run up to 4 builders\?"/);
  for (const bad of ['0', '-1', '2.5', 'two', '']) {
    const r = cli(p.root, 'add', 'builder', '--count', bad);
    assert.equal(r.status, 1, `--count ${JSON.stringify(bad)}`);
    assert.match(r.stderr, /--count must be a whole number from 1/);
  }
  const same = cli(p.root, 'add', 'builder', '--count', '2');
  assert.equal(same.status, 1);
  assert.match(same.stderr, /already has 2 builders/);
  const other = cli(p.root, 'add', 'tech-writer', '--count', '2');
  assert.equal(other.status, 1);
  assert.match(other.stderr, /--count is for the builders only/);
  const plain = cli(p.root, 'add', 'builder');
  assert.equal(plain.status, 1);
  assert.match(plain.stderr, /id: builder is already on the team; more builders: team-role.js add builder --instance builder-<n>, or --count <n>/);
  assert.equal(text(), before);
  assert.equal(p.git('rev-parse', 'HEAD'), head);
});

// set-cap: the owner's decision, recorded and verifying, is the only way the cap moves
// the owner's answer in a question box to a question logged for them, recorded as their decision
function answered(g, text, reply, { options = ['Yes', 'No'], approves, label } = {}) {
  const q = R.recordQuestion({ projectRoot: g.root, text, asker: { instance: 'chief-of-staff' }, options, approves, by: COS }).id;
  return g.decide(g.askUser(text, reply, { options }), reply, label, [q]);
}
const upTo = (n) => `Do you want the team to run up to ${n} builders?`;

function capProject(more = () => null) {
  const { goalProject } = require('./testing/goal-fixture.js');
  const g = goalProject();
  const git = (...a) => execFileSync('git', a, { cwd: g.root, stdio: 'pipe' }).toString();
  const dec = g.decide(g.say('Yes, run four or five builders.'), 'Yes, run four or five builders.');
  // decisions the owner made: about something else, and about the cap in words that do not name it
  const unrelated = g.decide(g.say('Yes, only through a validated command.'), 'Yes, only through a validated command.');
  const five = answered(g, upTo(5), 'Yes');
  const extra = more(g);
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  fs.copyFileSync(path.join(MANIFEST_FIXTURE, 'team.json'), path.join(g.root, '.delivery', 'team', 'team.json'));
  fs.copyFileSync(path.join(MANIFEST_FIXTURE, 'hosts.json'), path.join(g.root, '.delivery', 'team', 'hosts.json'));
  git('add', '--', path.join('.delivery', 'team')); git('commit', '-q', '-m', 'init');
  const p = { root: g.root, git, extra, team: () => JSON.parse(fs.readFileSync(path.join(g.root, '.delivery', 'team', 'team.json'), 'utf8')) };
  return { p, dec, unrelated, five };
}

test('team-role set-cap builders: words that say what not to do lower the cap and never raise it', () => {
  const { p } = capProject((g) => g.decide(g.say('Do not add more builders'), 'Do not add more builders'));
  const dec = p.extra;
  const up = cli(p.root, 'set-cap', 'builders', '5', '--record', dec);
  assert.equal(up.status, 1);
  assert.match(up.stderr + up.stdout, /builders_cap stays as it is: dec-\S+ does not raise the cap to 5/);
  assert.equal(p.team().budget.builders_cap, 3);
  const down = cli(p.root, 'set-cap', 'builders', '2', '--record', dec);
  assert.equal(p.team().budget.builders_cap, 2, down.stderr);
});

test('team-role set-cap builders: raises builders_cap on a verifying owner decision, committing team.json alone', () => {
  const { p, five: dec } = capProject();
  const head = p.git('rev-parse', 'HEAD');
  const dry = cli(p.root, 'set-cap', 'builders', '5', '--record', dec, '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, new RegExp(`would set builders_cap to 5 under ${dec}`));
  assert.equal(p.team().budget.builders_cap, 3, 'a dry run writes nothing');
  assert.equal(p.git('rev-parse', 'HEAD'), head);
  const r = cli(p.root, 'set-cap', 'builders', '5', '--record', dec);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /set builders_cap to 5/);
  assert.deepEqual(p.team().budget, { max_roles: 12, builders_cap: 5, staleness_hours: 2 }, 'only the cap changes');
  assert.deepEqual(lastCommit(p), [`team: builders_cap 5 under ${dec} (team-role.js)`, TEAM_GIT]);
  // the raised cap is what add builder --count now reads
  const more = cli(p.root, 'add', 'builder', '--count', '5');
  assert.equal(more.status, 0, more.stderr);
  assert.equal(p.team().roles.find((x) => x.id === 'builder').instances.length, 5);
});

test('team-role set-cap builders: refuses without a verifying owner decision, and any cap the team would break', () => {
  const { p, dec, unrelated } = capProject();
  const text = () => fs.readFileSync(path.join(p.root, '.delivery', 'team', 'team.json'), 'utf8');
  const before = text();
  const head = p.git('rev-parse', 'HEAD');
  const refused = (args, re) => {
    const r = cli(p.root, 'set-cap', ...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, re, args.join(' '));
    assert.equal(r.stdout, '');
  };
  refused(['builders', '5'], /builders_cap stays as it is: the cap changes only on an owner decision record/);
  refused(['builders', '5', '--record', 'in-pc-000001'], /only on an owner decision record/);
  refused(['builders', '5', '--record', 'dec-chief-of-staff-999999'], /builders_cap stays as it is: dec-chief-of-staff-999999 does not verify/);
  refused(['builders', '2', '--record', unrelated], new RegExp(`builders_cap stays as it is: ${unrelated} is not about the builders`));
  refused(['builders', 'two', '--record', dec], /the cap must be a whole number from 1/);
  refused(['builders', '0', '--record', dec], /the cap must be a whole number from 1/);
  refused(['roles', '5', '--record', dec], /set-cap takes builders, not roles/);
  refused(['builders', '3', '--record', dec], /builders_cap is already 3/);
  // the fixture runs two builders: a cap of one would make the manifest invalid
  refused(['builders', '1', '--record', dec], /would make team.json invalid:\n {2}team.json: 2 builders exceed builders_cap 1/);
  const u = spawnSync(process.execPath, [CLI, 'set-cap', 'builders', '--project', p.root], { encoding: 'utf8' });
  assert.equal(u.status, 2);
  assert.match(u.stderr, /usage:/);
  assert.equal(text(), before);
  assert.equal(p.git('rev-parse', 'HEAD'), head);
});

// what verifies is not always the owner's word: a revoked record, one resting on an agent's message and
// a captured input are each refused (the command line cannot build these, so the verifier is given)
test('team-role set-cap builders: a revoked record, an agent\'s words and a bare input are not the owner\'s decision', () => {
  const p = project();
  const before = fs.readFileSync(path.join(p.root, '.delivery', 'team', 'team.json'), 'utf8');
  const human = { kind: 'input', source: 'human', text: 'yes, two builders' };
  const v = (over) => () => ({ ok: true, notes: [], chain: [{ kind: 'decision', quote: 'yes, two builders' }, human], ...over });
  const ok = setCap(p.root, 'builders', '2', { record: 'dec-x-1', verifyRecord: v({}) });
  assert.equal(ok.code, 0, ok.out);
  assert.equal(p.team().budget.builders_cap, 2);
  p.git('reset', '-q', '--hard', 'HEAD~1');
  const cases = [
    [v({ notes: ['revoked by dec-x-2'] }), /dec-x-1 was taken back by the owner \(dec-x-2\)/],
    [v({ chain: [{ kind: 'decision', quote: 'yes' }, { kind: 'input', source: 'agent', text: 'raise it' }] }), /rests on a agent message, not the owner's words/],
    [v({ chain: [{ kind: 'decision', quote: 'yes' }] }), /rests on no captured input from the owner/],
    [v({ chain: [{ kind: 'question', quote: 'yes' }, human] }), /dec-x-1 is not an owner decision/],
    [() => ({ ok: false, code: 'not_found' }), /dec-x-1 does not verify \(not_found\)/],
    [() => { throw new Error('store unreadable'); }, /dec-x-1 does not verify \(no result\)/],
  ];
  for (const [verifyRecord, re] of cases) {
    const r = setCap(p.root, 'builders', '2', { record: 'dec-x-1', verifyRecord });
    assert.equal(r.code, 1, String(re));
    assert.match(r.out, re);
  }
  assert.equal(fs.readFileSync(path.join(p.root, '.delivery', 'team', 'team.json'), 'utf8'), before);
});

test('team-role set-cap builders: typed words never raise the cap, whatever they name', () => {
  const sentences = [
    ['5', 'Five builders is too many'],
    ['5', 'Retire five builders'],
    ['5', 'Should we run five builders'],
    ['5', 'Run twenty five builders'],
    ['9', 'Use 1,9 builders'],
    ['5', 'Not five builders, keep three.'],
    ['5', 'Yes, run five builders.'],
  ];
  const made = capProject((g) => ({
    typed: sentences.map(([n, words]) => [n, g.decide(g.say(words), words)]),
    refusal: g.decide(g.say('No, I will not raise the cap.'), 'No, I will not raise the cap.', 'budget:builders_cap=9'),
    pinned: g.decide(g.say('Run fewer builders.'), 'Run fewer builders.', 'budget:builders_cap=2'),
    labelled: g.decide(g.say('Yes, go down.'), 'Yes, go down.', 'budget:builders_cap=2'),
  }));
  const p = made.p;
  const { typed, refusal, pinned, labelled } = p.extra;
  const set = (n, id) => cli(p.root, 'set-cap', 'builders', n, '--record', id);
  const refused = (n, id, re) => { const r = set(n, id); assert.equal(r.status, 1, r.stdout); assert.match(r.stderr, re); assert.equal(p.team().budget.builders_cap, 3); };
  for (const [n, id] of typed) refused(n, id, new RegExp(`does not raise the cap to ${n}: only the owner's Yes in a question box to the logged question "Do you want the team to run up to ${n} builders\\?"`));
  refused('9', refusal, /does not raise the cap to 9/);
  // a scope label grants nothing, and narrows: it pins the record to its number
  refused('2', labelled, /is not about the builders/);
  refused('1', pinned, /is scoped to 2 builders, not 1/);
  // lowering adds nothing, so the owner's words about the builders are enough
  assert.equal(set('2', pinned).status, 0);
  assert.equal(p.team().budget.builders_cap, 2);
});

test('team-role set-cap builders: the owner\'s Yes to the logged question raises to its number only', () => {
  const made = capProject((g) => ({
    yes: answered(g, upTo(7), 'Yes'),
    other: answered(g, 'Should we stop at 8 builders?', 'Yes'),
    no: answered(g, upTo(8), 'No'),
    later: answered(g, upTo(8), 'Ask me next week'),
    // whoever logs the question says which options approve; only the Yes raises
    anyway: answered(g, upTo(8), 'No', { approves: ['Yes', 'No'] }),
    option: answered(g, 'Which should the team never run?', '8 builders', { options: ['8 builders', 'No'] }),
    narrowed: answered(g, upTo(8), 'Yes', { label: 'budget:builders_cap=6' }),
  }));
  const p = made.p;
  const { yes, other, no, later, anyway, option, narrowed } = p.extra;
  const set = (n, id) => cli(p.root, 'set-cap', 'builders', n, '--record', id);
  for (const id of [yes, other, no, later, anyway, option, narrowed]) {
    const r = set('8', id);
    assert.equal(r.status, 1, r.stdout);
    assert.equal(p.team().budget.builders_cap, 3);
  }
  const r = set('7', yes);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(p.team().budget.builders_cap, 7);
});

test('team-role set-cap builders: a lowering spends every Yes said before it, and a new Yes raises again', () => {
  const made = capProject((g) => {
    const old = answered(g, upTo(5), 'Yes');
    return { old, down: g.decide(g.say('Run two builders.'), 'Run two builders.'), again: () => answered(g, upTo(5), 'Yes') };
  });
  const p = made.p;
  const { old, down, again } = p.extra;
  const set = (n, id) => cli(p.root, 'set-cap', 'builders', n, '--record', id);
  assert.equal(set('5', old).status, 0);
  assert.equal(set('2', down).status, 0);
  for (const id of [old, made.five]) {
    const r = set('5', id);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /does not raise the cap to 5: the cap was lowered since that Yes/);
    assert.equal(p.team().budget.builders_cap, 2);
  }
  const later = set('5', again());
  assert.equal(later.status, 0, later.stderr);
  assert.equal(p.team().budget.builders_cap, 5);
});

// times set here, not by the fixture: the words a lowering rests on may be older than the Yes it has to spend
test('team-role set-cap builders: lowering on older words spends a later Yes too, and the time never goes back', () => {
  const C = require('./lib/confirmation.js');
  const p = project();
  const HOUR = 3600e3;
  const ago = (h) => new Date(Date.now() - h * HOUR).toISOString();
  const record = (quote, input) => () => ({ ok: true, notes: [], chain: [{ kind: 'decision', quote }, { kind: 'input', source: 'human', ...input }] });
  const yes = record('Yes', { text: 'Yes', asked: 'box', ts: ago(2) });
  const lower = record('run two builders', { text: 'run two builders', ts: ago(3) });
  const set = (n, verifyRecord) => setCap(p.root, 'builders', n, { record: 'dec-x-1', verifyRecord });
  const lowered = () => Date.parse(p.team().budget.builders_cap_lowered);
  const { check, fieldsOf } = C;
  try {
    C.check = () => ({ verdict: 'verified', major: 1, question: upTo(5) });
    C.fieldsOf = () => ({ multiSelect: false, choices: ['Yes', 'No'], answer: 'Yes' });
    assert.equal(set('5', yes).code, 0);
    assert.equal(set('2', lower).code, 0);
    const again = set('5', yes);
    assert.equal(again.code, 1, again.out);
    assert.match(again.out, /the cap was lowered since that Yes/);
    const ahead = new Date(Date.now() + HOUR).toISOString();
    rewrite(p, (t) => ({ ...t, budget: { ...t.budget, builders_cap: 4, builders_cap_lowered: ahead } }));
    const second = set('2', lower);
    assert.equal(second.code, 0, second.out);
    assert.equal(lowered(), Date.parse(ahead));
  } finally { Object.assign(C, { check, fieldsOf }); }
});

// a Yes is the owner's only as a box of one choice, between Yes and No, with nothing typed in its place
test('team-role set-cap builders: a Yes from a box of several choices, with other options or with other words does not raise', () => {
  const C = require('./lib/confirmation.js');
  const p = project();
  const question = upTo(5);
  const box = { multiSelect: false, choices: ['Yes', 'No'], answer: 'Yes' };
  const cases = [[box, 'Yes', 0], [{ ...box, multiSelect: true }, 'Yes', 1], [{ ...box, choices: ['Yes', 'No', 'Later'] }, 'Yes', 1], [box, 'Yes, but only three builders', 1]];
  const { check, fieldsOf } = C;
  try {
    C.check = () => ({ verdict: 'verified', major: 1, question });
    for (const [fields, text, code] of cases) {
      C.fieldsOf = () => fields;
      const verifyRecord = () => ({ ok: true, notes: [], chain: [{ kind: 'decision', quote: 'Yes' }, { kind: 'input', source: 'human', text, asked: 'box', ts: new Date().toISOString() }] });
      const r = setCap(p.root, 'builders', '5', { record: 'dec-x-1', verifyRecord, dryRun: true });
      assert.equal(r.code, code, `${JSON.stringify(fields)} ${text}: ${r.out}`);
    }
  } finally { Object.assign(C, { check, fieldsOf }); }
});

// the statement is what the recording agent wrote, and the unquoted words say anything: neither counts
test('team-role set-cap builders: the recording agent\'s statement and the unquoted words count for nothing', () => {
  const p = project();
  const verifyRecord = (words, statement, typed = words) => () => ({ ok: true, notes: [], chain: [{ kind: 'decision', quote: words, statement }, { kind: 'input', source: 'human', text: typed }] });
  const set = (...words) => setCap(p.root, 'builders', '2', { record: 'dec-x-1', verifyRecord: verifyRecord(...words) });
  assert.match(set('yes, two', 'run two builders').out, /is not about the builders/);
  assert.match(set('yes, two', 'x', 'yes, two. The builders wait.').out, /is not about the builders/);
  const ok = set('yes, two builders', 'something else');
  assert.equal(ok.code, 0, ok.out);
});

// a role session writes team.json in its own clone, which has no operator store: the record is verified in
// the shared project its role marker names (PR 129 re-review: dec-chief-of-staff-000215 came back not_found)
test('team-role set-cap builders: in a role session, verifies the record in the marker project and commits in the clone', () => {
  const { p, five: dec } = capProject();
  const roleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'role-staffing-'));
  const clone = path.join(roleDir, 'project');
  execFileSync('git', ['clone', '-q', p.root, clone], { stdio: 'pipe' });
  const cgit = (...a) => execFileSync('git', a, { cwd: clone, stdio: 'pipe' }).toString();
  cgit('config', 'user.email', 't@t'); cgit('config', 'user.name', 't');
  assert.equal(fs.existsSync(path.join(clone, '.delivery', 'operator')), false, 'the clone holds no operator store');
  fs.writeFileSync(path.join(roleDir, '.delivery-role.json'), JSON.stringify({ instance: 'staffing', role: 'staffing', project_root: p.root }));
  const sharedHead = p.git('rev-parse', 'HEAD');
  const r = spawnSync(process.execPath, [CLI, 'set-cap', 'builders', '5', '--record', dec], { cwd: roleDir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(clone, '.delivery', 'team', 'team.json'), 'utf8')).budget.builders_cap, 5);
  assert.match(cgit('log', '-1', '--format=%s'), new RegExp(`builders_cap 5 under ${dec}`));
  assert.equal(p.git('rev-parse', 'HEAD'), sharedHead, 'the shared checkout is not written');
  assert.equal(p.team().budget.builders_cap, 3);
});

// 8l1.2.2: growing or shrinking the builders never renames a live instance: claims, pull requests,
// team/<instance> branches and role directories are keyed by the name
test('team-role add builder --count: keeps every live instance name, old count-only teams included', () => {
  const { expandInstances, validateManifest } = require('./lib/manifest.js');
  const names = (p) => expandInstances(p.team()).filter((i) => i.role.id === 'builder').map((i) => i.instance);
  const p = project();
  rewrite(p, (t) => ({ ...t, budget: { ...(t.budget || {}), builders_cap: 4 }, roles: t.roles.map((r) => (r.id === 'builder' ? (({ count, instances, ...rest }) => rest)(r) : r)) }));
  assert.deepEqual(names(p), ['builder']);
  assert.equal(cli(p.root, 'add', 'builder', '--count', '2').status, 0);
  assert.deepEqual(names(p), ['builder', 'builder-2'], 'builder is not renamed builder-1');
  assert.equal(cli(p.root, 'add', 'builder', '--count', '3').status, 0);
  assert.deepEqual(names(p), ['builder', 'builder-2', 'builder-3']);
  // 8l1.2.3: a lower count retires the newest; nothing leaves team.json, and a new one takes a fresh name
  const live = (t) => expandInstances(t).filter((i) => i.role.id === 'builder' && !i.role.retired).map((i) => i.instance);
  const down = cli(p.root, 'add', 'builder', '--count', '2');
  assert.equal(down.status, 0, down.stderr);
  assert.match(down.stdout, /retired builder-3: reassign its claims/);
  assert.deepEqual(names(p), ['builder', 'builder-2', 'builder-3'], 'builder-3 stays in team.json');
  assert.deepEqual(live(p.team()), ['builder', 'builder-2']);
  assert.equal(cli(p.root, 'add', 'builder', '--count', '1').status, 0);
  assert.deepEqual(live(p.team()), ['builder']);
  assert.equal(cli(p.root, 'add', 'builder', '--count', '2').status, 0);
  assert.deepEqual(live(p.team()), ['builder', 'builder-4'], 'a retired name is not given out again');
  // a team that already runs builder-1..n keeps those names and grows past them
  const q = project();
  rewrite(q, (t) => ({ ...t, budget: { ...(t.budget || {}), builders_cap: 4 }, roles: t.roles.map((r) => (r.id === 'builder' ? (({ instances, ...rest }) => ({ ...rest, count: 2 }))(r) : r)) }));
  assert.deepEqual(names(q), ['builder-1', 'builder-2']);
  assert.equal(cli(q.root, 'add', 'builder', '--count', '3').status, 0);
  assert.deepEqual(names(q), ['builder-1', 'builder-2', 'builder-3']);
  // the manifest refuses a malformed list
  const bad = (instances, count) => validateManifest({ ...q.team(), roles: q.team().roles.map((r) => (r.id === 'builder' ? { ...r, instances, count } : r)) }, JSON.parse(fs.readFileSync(path.join(q.root, '.delivery', 'team', 'hosts.json'), 'utf8')));
  assert.ok(bad(['builder', 'builder'], 2).some((x) => /twice/.test(x)));
  assert.ok(bad(['builder', 'helper-2'], 2).some((x) => /invalid "instances"/.test(x)));
  assert.ok(bad(['builder', 'builder-2'], 3).some((x) => /count 3 but 2 instances/.test(x)));
  assert.deepEqual(bad(['builder', 'builder-2'], 2), []);
});

// 8l1.2.3: claims and pull requests are keyed by the instance's name, so one that holds either is not retired
test('team-role add builder --count: a lower count refuses while a builder it would retire holds a live claim or an open PR', () => {
  const p = project();
  rewrite(p, (t) => ({ ...t, product_github: 'o/product', budget: { ...t.budget, builders_cap: 3 }, roles: t.roles.map((r) => (r.id === 'builder' ? (({ count, ...rest }) => ({ ...rest, instances: ['builder', 'builder-2', 'builder-3'] }))(r) : r)) }));
  const head = p.git('rev-parse', 'HEAD');
  const bead = (id, instance, updated, status = 'in_progress') => [id, { id, title: id, status, assignee: `u@pc/${instance}`, updated_at: new Date(updated).toISOString() }];
  const tracker = (...rows) => fs.writeFileSync(fakeStore(p.root, 'bd'), JSON.stringify({ issues: Object.fromEntries(rows), deps: [] }));
  const github = (prs) => fs.writeFileSync(fakeStore(p.root, 'gh'), JSON.stringify({ repo: 'o/product', prs }));
  const now = Date.now();
  const refused = (why, ...args) => {
    const r = cli(p.root, 'add', 'builder', '--count', '1', ...args);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, why);
    assert.equal(p.git('rev-parse', 'HEAD'), head, 'nothing is committed');
    assert.equal(p.git('status', '--porcelain').trim(), '');
    return r.stderr;
  };

  tracker(bead('x-1', 'builder-2', now));
  github({});
  refused(/builder-2 has x-1 in progress\. /);
  refused(/builder-2 has x-1 in progress\. /, '--dry-run');

  tracker();
  github({ 7: { headRefName: 'team/builder-3' } });
  refused(/builder-3 has pull request 7 open\. /);

  tracker(bead('x-1', 'builder-2', now), bead('x-2', 'builder-3', now));
  github({ 7: { headRefName: 'team/builder-3' } });
  refused(/builder-2 has x-1 in progress; builder-3 has x-2 in progress, pull request 7 open\. /);

  // what cannot be read may hold either
  fs.rmSync(fakeStore(p.root, 'gh'));
  refused(/whether builder-2, builder-3 still holds work was not read \(gh pr list/);
  github({});
  fs.writeFileSync(fakeStore(p.root, 'bd'), 'not json');
  refused(/whether builder-2, builder-3 still holds work was not read \(bd list/);

  // a role session's clone has no tracker of its own: the claims are the shared project's
  const roleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-role-staffing-'));
  fs.writeFileSync(path.join(roleDir, '.delivery-role.json'), JSON.stringify({ role: 'staffing', instance: 'staffing', project_root: p.root }));
  execFileSync('git', ['clone', '-q', p.root, path.join(roleDir, 'project')], { stdio: 'pipe' });
  fs.mkdirSync(path.join(p.root, '.beads'));
  fs.writeFileSync(path.join(p.root, '.beads', 'fake-store.json'), JSON.stringify({ issues: Object.fromEntries([bead('x-3', 'builder-3', now)]), deps: [] }));
  const env = { ...fakes(p.root), BD_FAKE_STORE: 'beads-dir' };
  delete env.BEADS_DIR;
  const seated = spawnSync(process.execPath, [CLI, 'add', 'builder', '--count', '1'], { cwd: roleDir, env, encoding: 'utf8' });
  assert.equal(seated.status, 1, seated.stdout);
  assert.match(seated.stderr, /builder-3 has x-3 in progress\. /);
  fs.rmSync(path.join(p.root, '.beads'), { recursive: true });

  // the builder that stays may hold anything; a dead claim, a closed bead and a merged PR hold nobody
  tracker(bead('x-1', 'builder', now), bead('x-2', 'builder-2', now - 3 * 3600e3), bead('x-3', 'builder-3', now, 'closed'));
  github({ 7: { headRefName: 'team/builder' }, 8: { headRefName: 'team/builder-3', state: 'MERGED' } });
  const r = cli(p.root, 'add', 'builder', '--count', '1');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /retired builder-2, builder-3: reassign its claims/);
});

// 8l1.2.4: the same holds for the two other ways to retire a builder
test('team-role remove and change --retired true: refuse a builder that holds a live claim or an open PR', () => {
  const p = project();
  rewrite(p, (t) => ({ ...t, product_github: 'o/product', budget: { ...t.budget, builders_cap: 3 }, roles: t.roles.map((r) => (r.id === 'builder' ? (({ count, ...rest }) => ({ ...rest, instances: ['builder', 'builder-2', 'builder-3'] }))(r) : r)) }));
  const head = p.git('rev-parse', 'HEAD');
  const tracker = (issues) => fs.writeFileSync(fakeStore(p.root, 'bd'), JSON.stringify({ issues, deps: [] }));
  tracker({ 'x-1': { id: 'x-1', title: 'x-1', status: 'in_progress', assignee: 'u@pc/builder-2', updated_at: new Date().toISOString() } });
  fs.writeFileSync(fakeStore(p.root, 'gh'), JSON.stringify({ repo: 'o/product', prs: { 7: { headRefName: 'team/builder-3' } } }));
  for (const [args, why] of [
    [['remove', 'builder-2'], /builder-2 has x-1 in progress\. /],
    [['remove', 'builder-3', '--dry-run'], /builder-3 has pull request 7 open\. /],
    [['change', 'builder-2', '--retired', 'true'], /builder-2 has x-1 in progress\. /],
  ]) {
    const r = cli(p.root, ...args);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, why);
    assert.equal(p.git('rev-parse', 'HEAD'), head, 'nothing is committed');
    assert.equal(p.git('status', '--porcelain').trim(), '');
  }
  // a change that retires nobody is not held up, and the builder that holds nothing can go
  for (const args of [['change', 'builder-2', '--model', 'haiku'], ['remove', 'builder']]) {
    const r = cli(p.root, ...args, '--dry-run');
    assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
  }
  assert.match(cli(p.root, 'change', 'builder-2', '--retired', 'false').stderr, /already is as asked/);

  // a role session's clone has no tracker of its own: the claims are the shared project's
  const roleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-role-staffing-'));
  fs.writeFileSync(path.join(roleDir, '.delivery-role.json'), JSON.stringify({ role: 'staffing', instance: 'staffing', project_root: p.root }));
  execFileSync('git', ['clone', '-q', p.root, path.join(roleDir, 'project')], { stdio: 'pipe' });
  fs.mkdirSync(path.join(p.root, '.beads'));
  fs.writeFileSync(path.join(p.root, '.beads', 'fake-store.json'), fs.readFileSync(fakeStore(p.root, 'bd')));
  const env = { ...fakes(p.root), BD_FAKE_STORE: 'beads-dir' };
  delete env.BEADS_DIR;
  const seated = spawnSync(process.execPath, [CLI, 'remove', 'builder-2'], { cwd: roleDir, env, encoding: 'utf8' });
  assert.equal(seated.status, 1, seated.stdout);
  assert.match(seated.stderr, /builder-2 has x-1 in progress\. /);
  fs.rmSync(path.join(p.root, '.beads'), { recursive: true });

  tracker({});
  const r = cli(p.root, 'remove', 'builder-2');
  assert.equal(r.status, 0, r.stderr);
});

// 8l1.2.2 done-when 2: count 1->2 on a manifest whose builder is a live session keeps that session on
// the team: team status reads it live under its own name, nothing extra, and only builder-2 to start
test('team-role add builder --count 2: a live builder stays live under its name, builder-2 is the one to start', () => {
  const { registerInstance } = require('./lib/roster.js');
  const { teamStatus } = require('./team-status.js');
  const p = project();
  rewrite(p, (t) => ({ ...t, budget: { ...(t.budget || {}), builders_cap: 2 }, roles: t.roles.map((r) => (r.id === 'builder' ? (({ count, instances, ...rest }) => rest)(r) : r)) }));
  const b = p.team().roles.find((r) => r.id === 'builder');
  const now = new Date().toISOString();
  registerInstance(p.root, { instance: 'builder', session_id: 's-builder', host: b.host, model: b.model, role_dir: path.join(p.root, '..', 'team', 'builder'), now });
  const before = teamStatus(p.root, { now });
  assert.equal(before.rows.find((r) => r.instance === 'builder').state, 'live');
  const r = cli(p.root, 'add', 'builder', '--count', '2');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /instances: builder, builder-2/);
  const after = teamStatus(p.root, { now });
  assert.equal(after.rows.find((x) => x.instance === 'builder').state, 'live', 'the live builder keeps its instance');
  assert.deepEqual(after.drift.extra, [], 'the live session is not orphaned as an extra instance');
  assert.deepEqual(after.drift.missing.filter((x) => x.startsWith('builder')), ['builder-2'], 'only the new builder is to start');
  assert.equal(after.rows.some((x) => x.instance === 'builder-1'), false);
});

const sha = (file) => require('crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const teamFile = (p) => path.join(p.root, '.delivery', 'team', 'team.json');
const hostsFile = (p) => path.join(p.root, '.delivery', 'team', 'hosts.json');
// the fixture's builder as one plain entry, the way a live team starts
const oneBuilder = (p, cap = 3) => rewrite(p, (t) => ({ ...t, budget: { ...(t.budget || {}), builders_cap: cap }, roles: t.roles.map((r) => (r.id === 'builder' ? (({ count, instances, ...rest }) => rest)(r) : r)) }));

test('team-runtime-08 c1: add a second builder, change its model, remove it; team-status lists each step and builder keeps its name', () => {
  const { teamStatus, renderStatus } = require('./team-status.js');
  const p = project();
  oneBuilder(p);
  const now = new Date().toISOString();
  const row = (inst) => teamStatus(p.root, { now }).rows.find((r) => r.instance === inst);
  const add = cli(p.root, 'add', 'builder', '--instance', 'builder-2');
  assert.equal(add.status, 0, add.stderr);
  assert.match(add.stdout, /^team-role: added builder-2 to builder; committed/);
  assert.match(add.stdout, /\| builder \| builder \| pc \| sonnet \| active \|\n\| builder-2 \| builder \| pc \| sonnet \| active \|/, 'the instances follow the change');
  assert.deepEqual(p.team().roles.find((r) => r.id === 'builder').instances, [{ id: 'builder' }, { id: 'builder-2' }]);
  assert.equal(row('builder').role, 'builder', 'the first builder keeps its name, so its directory and team/builder branch');
  assert.equal(row('builder-2').state, 'missing', 'builder-2 is the one to start');
  const change = cli(p.root, 'change', 'builder-2', '--model', 'opus');
  assert.equal(change.status, 0, change.stderr);
  assert.match(change.stdout, /^team-role: changed builder-2 model sonnet -> opus; committed/);
  assert.equal(row('builder-2').model, 'opus');
  assert.equal(row('builder').model, 'sonnet', 'only builder-2 changes');
  const remove = cli(p.root, 'remove', 'builder-2');
  assert.equal(remove.status, 0, remove.stderr);
  assert.match(remove.stdout, /^team-role: retired builder-2 \(it stays in team.json/);
  assert.match(remove.stdout, /\| builder-2 \| builder \| pc \| opus \| retired \|/);
  assert.equal(row('builder-2').state, 'retired');
  assert.notEqual(row('builder').state, 'retired', 'its sibling stays on the team');
  assert.match(renderStatus(teamStatus(p.root, { now })), /\| builder-2 \| builder \| pc \| opus \|\s*\| retired \|/);
  assert.deepEqual(p.team().roles.find((r) => r.id === 'builder').instances, [{ id: 'builder' }, { id: 'builder-2', model: 'opus', retired: true }], 'still in team.json');
  assert.deepEqual(lastCommit(p), ['team: change builder-2 (team-role.js)', TEAM_GIT]);
  // its id is not given out again, and it comes back with change --retired false
  const again = cli(p.root, 'add', 'builder', '--instance', 'builder-2');
  assert.equal(again.status, 1);
  assert.match(again.stderr, /^team-role: id: builder-2 is already on the team \(retired; bring it back: team-role.js change builder-2 --retired false\)/);
  const back = cli(p.root, 'change', 'builder-2', '--retired', 'false');
  assert.equal(back.status, 0, back.stderr);
  assert.equal(row('builder-2').state, 'missing');
});

test('team-runtime-08 c1: a retired builder is refused by prepare-role while its sibling is not; a count entry keeps its names when changed', () => {
  const { expandInstances, validateManifest, loadManifest } = require('./lib/manifest.js');
  const { prepareRole } = require('./prepare-role.js');
  const p = project();
  // the fixture's builder has count 2: builder-1 and builder-2
  const r = cli(p.root, 'remove', 'builder-2');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(p.team().roles.find((x) => x.id === 'builder').instances, [{ id: 'builder-1' }, { id: 'builder-2', retired: true }], 'count became instances, names kept');
  assert.equal(p.team().roles.find((x) => x.id === 'builder').count, undefined);
  const { team, hosts } = loadManifest(p.root);
  assert.deepEqual(validateManifest(team, hosts), []);
  const state = Object.fromEntries(expandInstances(team).filter((i) => i.role.id === 'builder').map((i) => [i.instance, Boolean(i.role.retired)]));
  assert.deepEqual(state, { 'builder-1': false, 'builder-2': true });
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-role-dirs-'));
  const prep = (instance) => { try { prepareRole({ projectRoot: p.root, instance, teamDir, pluginRoot: path.join(__dirname, '..') }); return 'prepared'; } catch (err) { return err.message; } };
  assert.match(prep('builder-2'), /instance "builder-2" is retired/);
  assert.doesNotMatch(prep('builder-1'), /retired/);
  // builders_cap counts only the live ones
  assert.deepEqual(validateManifest({ ...team, budget: { ...team.budget, builders_cap: 1 } }, hosts), []);
  const live = { ...team, roles: team.roles.map((x) => (x.id === 'builder' ? { ...x, instances: [{ id: 'builder-1' }, { id: 'builder-2' }] } : x)), budget: { ...team.budget, builders_cap: 1 } };
  assert.ok(validateManifest(live, hosts).some((x) => /2 builders exceed builders_cap 1/.test(x)));
});

test('team-runtime-08 c2: each refusal exits 1 on a line starting with its field (host, brief, id, model, builders_cap), team.json byte for byte as before', () => {
  const p = project();
  fs.mkdirSync(path.join(p.root, '.delivery', 'team', 'briefs'), { recursive: true });
  fs.writeFileSync(path.join(p.root, '.delivery', 'team', 'briefs', 'data-eng.md'), '# Data engineer\n');
  const before = sha(teamFile(p));
  const refused = (args, re) => {
    const r = cli(p.root, ...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, re, args.join(' '));
    assert.equal(sha(teamFile(p)), before, `team.json bytes unchanged after ${args.join(' ')}`);
  };
  refused(['add', 'tech-writer', '--host', 'nowhere'], /^team-role: host: unknown host "nowhere"; valid hosts: pc, buildbox, cloud/);
  refused(['change', 'builder-1', '--host', 'nowhere'], /^team-role: host: unknown host "nowhere"; valid hosts: pc, buildbox, cloud/);
  refused(['add', 'ml-eng', '--brief', 'project/ml-eng'], /^team-role: brief: unknown brief "project\/ml-eng" \(no brief file for it\); valid briefs: .*delivery\/builder.*project\/data-eng/);
  refused(['change', 'builder-1', '--brief', 'delivery/astronaut'], /^team-role: brief: unknown brief "delivery\/astronaut"/);
  refused(['add', 'builder', '--instance', 'builder-2'], /^team-role: id: builder-2 is already on the team/);
  refused(['add', 'chief-of-staff'], /^team-role: id: chief-of-staff is already on the team/);
  refused(['add', 'data-eng', '--brief', 'project/data-eng'], /^team-role: model: missing: project\/data-eng declares no default_model/);
  refused(['change', 'builder-1', '--model'], /^team-role: model: missing/);
  rewrite(p, (t) => ({ ...t, budget: { ...t.budget, builders_cap: 2 } }));
  const capped = sha(teamFile(p));
  const over = cli(p.root, 'add', 'builder', '--instance', 'builder-3');
  assert.equal(over.status, 1);
  assert.match(over.stderr, /^team-role: builders_cap: 3 builders is above builders_cap 2/);
  assert.equal(sha(teamFile(p)), capped);
  assert.equal(p.git('log', '-1', '--format=%s').trim(), 'fixture', 'nothing refused was committed');
  // the same project brief with a model is accepted
  const ok = cli(p.root, 'add', 'data-eng', '--brief', 'project/data-eng', '--model', 'sonnet');
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(p.team().roles.find((x) => x.id === 'data-eng'), { id: 'data-eng', brief: 'project/data-eng', host: 'pc', model: 'sonnet' });
});

test('team-runtime-08 c4: hosts are added, changed and removed with the command; a taken name, an absent field and a host a role still names are refused, hosts.json unchanged', () => {
  const p = project();
  const add = cli(p.root, 'host', 'add', 'lab', '--kind', 'ssh', '--bd', 'native', '--headless', 'true', '--desktop-apps', 'false');
  assert.equal(add.status, 0, add.stderr);
  assert.match(add.stdout, /^team-role: added host lab \(kind ssh, bd native, headless true, desktop_apps false\); committed/);
  const hosts = () => JSON.parse(fs.readFileSync(hostsFile(p), 'utf8')).hosts;
  assert.deepEqual(hosts().lab, { kind: 'ssh', bd: 'native', headless: true, desktop_apps: false });
  assert.deepEqual(lastCommit(p), ['team: add host lab (team-role.js)', path.posix.join('.delivery', 'team', 'hosts.json')]);
  const change = cli(p.root, 'host', 'change', 'lab', '--headless', 'false');
  assert.equal(change.status, 0, change.stderr);
  assert.match(change.stdout, /changed host lab headless true -> false/);
  assert.equal(hosts().lab.headless, false);
  const before = sha(hostsFile(p));
  const refused = (args, re) => {
    const r = cli(p.root, 'host', ...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, re, args.join(' '));
    assert.equal(sha(hostsFile(p)), before, `hosts.json bytes unchanged after ${args.join(' ')}`);
  };
  refused(['add', 'lab', '--kind', 'pc', '--bd', 'native', '--headless', 'false', '--desktop-apps', 'true'], /^team-role: host: lab is already in hosts.json/);
  refused(['add', 'lab2', '--kind', 'ssh'], /^team-role: bd: missing: host add needs --bd native\|wrapper\|remote, --headless true\|false, --desktop-apps true\|false/);
  refused(['add', 'lab2', '--kind', 'moon', '--bd', 'native', '--headless', 'true', '--desktop-apps', 'false'], /^team-role: kind: --kind must be one of pc, ssh, cloud, not "moon"/);
  refused(['change', 'nowhere', '--headless', 'true'], /^team-role: host: unknown host "nowhere"; valid hosts: pc, buildbox, cloud, lab/);
  refused(['remove', 'buildbox'], /^team-role: host: buildbox is still named by role progress-observer/);
  // a retired role still names its host: removing that host would break team.json at the next load
  rewrite(p, (t) => ({ ...t, roles: [...t.roles, { id: 'old-writer', brief: 'delivery/tech-writer', host: 'cloud', model: 'sonnet', retired: true }] }));
  const r = cli(p.root, 'host', 'remove', 'cloud');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^team-role: host: cloud is still named by role old-writer \(retired\)/);
  assert.ok(hosts().cloud);
  const gone = cli(p.root, 'host', 'remove', 'lab');
  assert.equal(gone.status, 0, gone.stderr);
  assert.equal(hosts().lab, undefined, 'an unused host is deleted');
  assert.match(gone.stdout, /hosts: pc, buildbox, cloud$/m);
});

test('team-role: two changes at once both land, one after the other, and team.json stays valid JSON', async () => {
  const p = project();
  const run = (args) => new Promise((resolve) => {
    const c = require('child_process').spawn(process.execPath, [CLI, ...args, '--project', p.root]);
    let err = '';
    c.stderr.on('data', (d) => { err += d; });
    c.on('close', (code) => resolve({ code, err }));
  });
  const [a, b] = await Promise.all([run(['add', 'tech-writer']), run(['add', 'reality-checker'])]);
  assert.equal(a.code, 0, a.err);
  assert.equal(b.code, 0, b.err);
  const ids = p.team().roles.map((r) => r.id);
  assert.ok(ids.includes('tech-writer') && ids.includes('reality-checker'), 'neither change is lost');
  assert.equal(p.git('status', '--porcelain').trim(), '');
});

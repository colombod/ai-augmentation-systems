// scripts/team-status.test.js — run with: node --test scripts/team-status.test.js
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { teamStatus, renderStatus } = require('./team-status.js');
const { registerInstance } = require('./lib/roster.js');
const { shipped } = require('./testing/gate-fixture.js');

const TEMPLATES = path.join(__dirname, '..', 'templates');
// the full manifest the tests run against (templates/ holds the minimal one users start from)
const MANIFEST_FIXTURE = path.join(__dirname, 'testing', 'manifest');

function scratchProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'status-'));
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  fs.copyFileSync(path.join(MANIFEST_FIXTURE, 'team.json'), path.join(root, '.delivery', 'team', 'team.json'));
  fs.copyFileSync(path.join(MANIFEST_FIXTURE, 'hosts.json'), path.join(root, '.delivery', 'team', 'hosts.json'));
  return root;
}

const NOW = '2026-10-12T12:00:00Z';

test('every manifest instance is missing when the roster is empty', () => {
  const root = scratchProject();
  const s = teamStatus(root, { now: NOW, staleHours: 2 });
  assert.equal(s.rows.length, 8);
  assert.deepEqual(s.drift.missing, ['chief-of-staff', 'staffing', 'product-manager', 'delivery-lead', 'progress-observer', 'spike-researcher', 'builder-1', 'builder-2']);
  assert.ok(renderStatus(s).includes('Missing: chief-of-staff'));
});

test('live, stale, extra and wrong_model are reported', () => {
  const root = scratchProject();
  registerInstance(root, { instance: 'chief-of-staff', session_id: 'a', host: 'pc', model: 'opus', role_dir: '/x', now: '2026-10-12T11:30:00Z' });
  registerInstance(root, { instance: 'staffing', session_id: 'b', host: 'pc', model: 'sonnet', role_dir: '/x', now: '2026-10-12T08:00:00Z' });
  registerInstance(root, { instance: 'builder-1', session_id: 'c', host: 'pc', model: 'haiku', role_dir: '/x', now: NOW });
  registerInstance(root, { instance: 'wizard', session_id: 'd', host: 'pc', model: 'haiku', role_dir: '/x', now: NOW });
  const s = teamStatus(root, { now: NOW, staleHours: 2 });
  const byId = Object.fromEntries(s.rows.map((r) => [r.instance, r]));
  assert.equal(byId['chief-of-staff'].state, 'live');
  assert.equal(byId['staffing'].state, 'stale');
  assert.deepEqual(s.drift.stale, ['staffing']);
  assert.deepEqual(s.drift.extra, ['wizard']);
  assert.deepEqual(s.drift.wrong_model, [{ instance: 'builder-1', expected: 'sonnet', actual: 'haiku' }]);
  const text = renderStatus(s);
  assert.ok(text.includes('| chief-of-staff | chief-of-staff | pc | opus | a | live |'));
  assert.ok(text.includes('Wrong model: builder-1 expected sonnet, running haiku'));
});

// A role joins in a print-mode run that ends after its first turn. Its roster entry is minutes old, so the time
// window alone called four roles live while one session was open.
test('live needs an open session: a role that joined and whose session ended is not running, which is no drift', () => {
  const root = scratchProject();
  const join = (instance, session_id, role_dir, now = NOW) => registerInstance(root, { instance, session_id, host: 'pc', model: { 'chief-of-staff': 'opus', 'product-manager': 'opus' }[instance] || 'sonnet', role_dir, now });
  join('chief-of-staff', 'a', '/t/chief-of-staff');
  join('product-manager', 'b', '/t/product-manager');
  join('delivery-lead', 'c', '/t/delivery-lead');
  join('builder-1', 'd', '/t/builder-1');
  join('staffing', 'e', '/t/staffing', '2026-10-12T08:00:00Z');
  const open = [
    { sessionId: 'other', cwd: '/t/builder-1/product', status: 'busy' }, // by its folder, under another id
    { sessionId: 'b', cwd: '/elsewhere', status: 'idle' }, // by its id
    { sessionId: 'z', cwd: '/another/team/chief-of-staff', name: 'chief-of-staff', status: 'idle' }, // another team's
  ];
  const state = (o) => Object.fromEntries(teamStatus(root, { now: NOW, staleHours: 2, ...o }).rows.map((r) => [r.instance, r.state]));
  const got = state({ open });
  assert.deepEqual([got['chief-of-staff'], got['product-manager'], got['delivery-lead'], got['builder-1'], got.staffing, got['builder-2']], ['not running', 'live', 'not running', 'live', 'stale', 'missing']);
  const s = teamStatus(root, { now: NOW, staleHours: 2, open });
  assert.ok(!JSON.stringify(s.drift).includes('delivery-lead'), 'a turn that ended is not drift');
  assert.match(renderStatus(s), /\| delivery-lead \| delivery-lead \| pc \| sonnet \| c \| not running \|/);
  assert.match(renderStatus(s), /^not running: the role joined and its session has ended\./m);
  assert.doesNotMatch(renderStatus(teamStatus(root, { now: NOW, staleHours: 2, open: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }, { sessionId: 'd' }] })), /not running/);
  // the list is of this host only: a role on another one keeps what the roster says
  const named = teamStatus(root, { now: NOW, staleHours: 2, open }).rows.find((r) => r.instance === 'builder-2').host;
  registerInstance(root, { instance: 'delivery-lead', session_id: 'c', host: 'far', model: 'sonnet', role_dir: '/t/delivery-lead', now: NOW });
  assert.equal(state({ open, host: named })['delivery-lead'], 'live');
  registerInstance(root, { instance: 'delivery-lead', session_id: 'c', host: named, model: 'sonnet', role_dir: '/t/delivery-lead', now: NOW });
  assert.equal(state({ open, host: named })['delivery-lead'], 'not running');
  // the session that runs the command is running, listed or not (/delivery:team join checks its own row)
  assert.equal(state({ open: [], self: 'c' })['delivery-lead'], 'live');
  // a list that could not be read claims nothing about sessions, and says so
  const unread = teamStatus(root, { now: NOW, staleHours: 2, open: null });
  assert.equal(unread.rows.find((r) => r.instance === 'delivery-lead').state, 'live');
  assert.match(renderStatus(unread), /^Warning: the open sessions could not be listed \(claude agents --json\), so live means only seen on the roster lately$/m);
});

test('the command reads the open sessions itself', () => {
  const root = scratchProject();
  registerInstance(root, { instance: 'builder-1', session_id: 'd', host: 'pc', model: 'sonnet', role_dir: '/t/builder-1', now: new Date().toISOString() });
  registerInstance(root, { instance: 'builder-2', session_id: 'e', host: 'pc', model: 'sonnet', role_dir: '/t/builder-2', now: new Date().toISOString() });
  const bin = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'claude-')), 'claude');
  fs.writeFileSync(bin, `#!/bin/sh\n[ "$1 $2" = "agents --json" ] && echo '[{"sessionId":"d","cwd":"/t/builder-1","status":"idle"}]'\n`, { mode: 0o755 });
  const env = { ...process.env, DELIVERY_CLAUDE_BIN: bin };
  delete env.CLAUDE_CODE_SESSION_ID;
  const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'team-status.js'), '--project', root], { encoding: 'utf8', env });
  assert.match(r.stdout, /\| builder-1 \| .* \| live \|/, r.stdout + r.stderr);
  assert.match(r.stdout, /\| builder-2 \| .* \| not running \|/);
});

// a role directory whose marker says <model>, or holds <raw> as the marker's text; null writes no marker
function roleDir(model, raw) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'role-'));
  if (raw !== undefined) fs.writeFileSync(path.join(dir, '.delivery-role.json'), raw);
  else if (model !== null) fs.writeFileSync(path.join(dir, '.delivery-role.json'), JSON.stringify({ instance: 'builder-1', model }));
  return dir;
}

test('a wrong-model instance whose marker already has the manifest model is restart pending', () => {
  const root = scratchProject();
  registerInstance(root, { instance: 'builder-1', session_id: 'c', host: 'pc', model: 'haiku', role_dir: roleDir('sonnet'), now: NOW });
  const s = teamStatus(root, { now: NOW, staleHours: 2 });
  // the session still runs the old model, so it is still drift
  assert.deepEqual(s.drift.wrong_model, [{ instance: 'builder-1', expected: 'sonnet', actual: 'haiku', marker: 'sonnet' }]);
  const text = renderStatus(s);
  assert.ok(text.includes('Restart pending: builder-1 runs haiku; its marker already says sonnet, restart its session'));
  assert.ok(!text.includes('Wrong model: builder-1'));
  assert.ok(text.includes('## Roster drift'));
});

test('a wrong-model instance whose marker is still wrong reads Wrong model as before', () => {
  const root = scratchProject();
  registerInstance(root, { instance: 'builder-1', session_id: 'c', host: 'pc', model: 'haiku', role_dir: roleDir('haiku'), now: NOW });
  const s = teamStatus(root, { now: NOW, staleHours: 2 });
  assert.deepEqual(s.drift.wrong_model, [{ instance: 'builder-1', expected: 'sonnet', actual: 'haiku', marker: 'haiku' }]);
  const text = renderStatus(s);
  assert.ok(text.includes('Wrong model: builder-1 expected sonnet, running haiku'));
  assert.ok(!text.includes('Restart pending'));
});

test('a missing, unreadable or invalid marker is not a fix and never throws', () => {
  for (const dir of [roleDir(null), roleDir(undefined, '{not json'), roleDir(undefined, '"sonnet"'), roleDir(undefined, 'null'), path.join(os.tmpdir(), 'no-such-role-dir-x9'), undefined, 42]) {
    const root = scratchProject();
    registerInstance(root, { instance: 'builder-1', session_id: 'c', host: 'pc', model: 'haiku', role_dir: dir, now: NOW });
    const s = teamStatus(root, { now: NOW, staleHours: 2 });
    assert.deepEqual(s.drift.wrong_model, [{ instance: 'builder-1', expected: 'sonnet', actual: 'haiku' }]);
    const text = renderStatus(s);
    assert.ok(text.includes('Wrong model: builder-1 expected sonnet, running haiku'));
    assert.ok(!text.includes('Restart pending'));
  }
});

test('renderStatus says No drift when the roster matches', () => {
  const root = scratchProject();
  for (const [inst, model] of [['chief-of-staff', 'opus'], ['staffing', 'sonnet'], ['product-manager', 'opus'], ['delivery-lead', 'sonnet'], ['progress-observer', 'haiku'], ['spike-researcher', 'sonnet'], ['builder-1', 'sonnet'], ['builder-2', 'sonnet']]) {
    registerInstance(root, { instance: inst, session_id: inst, host: 'pc', model, role_dir: '/x', now: NOW });
  }
  const s = teamStatus(root, { now: NOW, staleHours: 2 });
  assert.ok(renderStatus(s).includes('No drift.'));
});

test('CLI exits 2 with a team-status message on a nonexistent project path', () => {
  const { execFileSync } = require('child_process');
  const scriptPath = path.join(__dirname, 'team-status.js');
  assert.throws(
    () => execFileSync(process.execPath, [scriptPath, '--project', '/nonexistent'], { stdio: 'pipe' }),
    (err) => err.status === 2 && String(err.stderr).includes('team-status:')
  );
});

test('CLI exits 1 when drift exists', () => {
  const { execFileSync } = require('child_process');
  const scriptPath = path.join(__dirname, 'team-status.js');
  const root = scratchProject();
  assert.throws(
    () => execFileSync(process.execPath, [scriptPath, '--project', root], { stdio: 'pipe' }),
    (err) => err.status === 1
  );
});

test('renderStatus with a project root prints a Manifest line, "not a git repo" outside git', () => {
  const root = scratchProject();
  const s = teamStatus(root, { now: NOW, staleHours: 2 });
  const text = renderStatus(s, root);
  assert.ok(text.includes(`Manifest: ${root} at `));
});

test('C: an unreachable bd is a warning line, not drift', () => {
  const root = scratchProject();
  const warning = 'bd unreachable from role directories: run bd init in the project root, then rerun prepare-role so the roles get BEADS_DIR';
  const down = teamStatus(root, { now: NOW, staleHours: 2, bdCheck: () => false });
  assert.equal(down.bd_reachable, false);
  assert.ok(renderStatus(down).includes(warning));
  const up = teamStatus(root, { now: NOW, staleHours: 2, bdCheck: () => true });
  assert.ok(!renderStatus(up).includes(warning));
  // CLI: no drift and no beads database at the project root still exits 0, with the warning.
  const now = new Date().toISOString();
  for (const [inst, model] of [['chief-of-staff', 'opus'], ['staffing', 'sonnet'], ['product-manager', 'opus'], ['delivery-lead', 'sonnet'], ['progress-observer', 'haiku'], ['spike-researcher', 'sonnet'], ['builder-1', 'sonnet'], ['builder-2', 'sonnet']]) {
    registerInstance(root, { instance: inst, session_id: inst, host: 'pc', model, role_dir: '/x', now });
  }
  const { execFileSync } = require('child_process');
  const env = { ...process.env, PATH: fs.mkdtempSync(path.join(os.tmpdir(), 'nobd-')) + path.delimiter + '/usr/bin' + path.delimiter + '/bin' };
  delete env.BEADS_DIR;
  const out = execFileSync(process.execPath, [path.join(__dirname, 'team-status.js'), '--project', root], { env, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  assert.ok(out.includes('No drift.'));
  assert.ok(out.includes(warning));
});

// Task 5: operator lines. A fixture project with five captured operator inputs, one decision, one
// ack and one inferred answer; then a git clone with an upstream to count unpublished entries.
test('operator lines: unpublished entries, inputs pending a record and inferred answers awaiting ratification', () => {
  const log = require('./lib/operator-log.js');
  const R = require('./lib/operator-records.js');
  const cp = require('child_process');
  const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  const git = (cwd, ...a) => cp.execFileSync('git', a, { cwd, env: gitEnv, stdio: ['ignore', 'pipe', 'pipe'] }).toString();

  // without an operator directory: all zero
  const empty = teamStatus(scratchProject(), { now: NOW, staleHours: 2, bdCheck: () => true });
  assert.deepEqual(empty.operator, { unpublished: 0, pending_inputs: [], unratified: [], notes: [] });
  const emptyText = renderStatus(empty);
  assert.ok(emptyText.includes('Operator entries unpublished: 0'));
  assert.ok(emptyText.includes('Operator inputs pending a record: 0\n'));
  assert.ok(emptyText.includes('Inferred answers awaiting ratification: 0\n'));

  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'status-remote-'));
  git(remote, 'init', '-q', '--bare');
  const root = scratchProject();
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 't@example.test'); git(root, 'config', 'user.name', 't'); git(root, 'config', 'commit.gpgsign', 'false');
  git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'init');
  git(root, 'remote', 'add', 'origin', remote);
  git(root, 'push', '-q', '-u', 'origin', 'HEAD');

  const SID = 'sess-cos';
  const tr = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'status-tr-')), 't.jsonl');
  const texts = ['Use Postgres for the orders service.', 'ok thanks', 'Ship the checkout flow behind a flag.', 'What about the mobile app?', 'Also look at billing later.'];
  fs.writeFileSync(tr, texts.map((t, i) => JSON.stringify({ type: 'user', origin: { kind: 'human' }, promptSource: 'typed', promptId: 'p' + i, uuid: 'u' + i,
    timestamp: `2026-10-13T10:00:0${i}.000Z`, sessionId: SID, message: { role: 'user', content: t } })).join('\n') + '\n');
  log.syncTranscript({ projectRoot: root, transcriptPath: tr, sessionId: SID, instance: 'chief-of-staff', role: 'chief-of-staff', host: 'pc' });
  const COS = { instance: 'chief-of-staff', role: 'chief-of-staff', session_id: SID, host: 'pc', machine: R.machineId() };
  const scope = (o) => ({ beads: [], labels: [], initiatives: [], ...o });
  const d = R.recordDecision({ projectRoot: root, cite: 'in-pc-000001', quote: 'use postgres for the orders service', statement: 'Orders use Postgres', scope: scope({ beads: ['ex-1'] }), by: COS });
  R.ack({ projectRoot: root, input: 'in-pc-000002', reason: 'conversational', by: COS });
  const a = R.recordAnswer({ projectRoot: root, cites: [d.id], question: 'Which database does the orders worker use?', answer: 'Postgres, like the service.',
    confidence: 'inferred', rationale: 'Same service family as ex-1, a reversible configuration choice.', scope: scope({ beads: ['ex-2'] }), by: COS });

  const s = teamStatus(root, { now: NOW, staleHours: 2, bdCheck: () => true, host: 'pc' });
  assert.deepEqual(s.operator.pending_inputs, ['in-pc-000003', 'in-pc-000004', 'in-pc-000005']);
  assert.deepEqual(s.operator.unratified, [a.id]);
  // 5 inputs on host pc and 3 records by chief-of-staff (on pc), none pushed
  assert.equal(s.operator.unpublished, 8);
  const text = renderStatus(s, root);
  assert.ok(text.includes('Operator entries unpublished: 8'), text);
  assert.ok(text.includes('Operator inputs pending a record: 3 (in-pc-000003, in-pc-000004, in-pc-000005)'), text);
  assert.ok(text.includes(`Inferred answers awaiting ratification: 1 (${a.id})`), text);
  // a host with no operator chains of its own has nothing unpublished
  assert.equal(teamStatus(root, { now: NOW, staleHours: 2, bdCheck: () => true, host: 'buildbox' }).operator.unpublished, 0);
  // the records are not in the user's checkout; once published to the delivery-operator branch, nothing is unpublished
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.equal(log.publish(root, { force: true, host: 'pc' }).published, true);
  assert.equal(teamStatus(root, { now: NOW, staleHours: 2, bdCheck: () => true, host: 'pc' }).operator.unpublished, 0);
  // without a remote the line says so instead of a count
  git(root, 'remote', 'remove', 'origin');
  const local = teamStatus(root, { now: NOW, staleHours: 2, bdCheck: () => true, host: 'pc' });
  assert.equal(local.operator.no_remote, true);
  assert.ok(local.operator.unpublished > 0, 'a local-only store still counts its entries');
  assert.ok(renderStatus(local, root).includes(`Operator entries unpublished: ${local.operator.unpublished} (no remote: the operator store is local only)`));
  // entries left unpublished for more than a day are called out
  const old = renderStatus({ ...s, operator: { ...s.operator, unpublished: 2, unpublished_since: new Date(Date.now() - 30 * 3600e3).toISOString() } });
  assert.ok(old.includes('Warning: operator entries unpublished for 30 hours: run operator.js publish, or check the remote'), old);
  assert.ok(!renderStatus(s).includes('unpublished for'), 'fresh entries are not a warning');
  // a fourth input listed as "..." after three ids
  const four = renderStatus({ ...s, operator: { ...s.operator, pending_inputs: ['a', 'b', 'c', 'd'] } });
  assert.ok(four.includes('Operator inputs pending a record: 4 (a, b, c, ...)'));
});

test('operator lines leave the exit code alone: no drift still exits 0 with pending inputs', () => {
  const log = require('./lib/operator-log.js');
  const root = scratchProject();
  const tr = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'status-tr-')), 't.jsonl');
  fs.writeFileSync(tr, JSON.stringify({ type: 'user', origin: { kind: 'human' }, promptSource: 'typed', promptId: 'p1', uuid: 'u1', timestamp: '2026-10-13T10:00:00.000Z',
    sessionId: 's', message: { role: 'user', content: 'Ship the checkout flow behind a flag.' } }) + '\n');
  log.syncTranscript({ projectRoot: root, transcriptPath: tr, sessionId: 's', instance: 'chief-of-staff', role: 'chief-of-staff', host: 'pc' });
  const now = new Date().toISOString();
  for (const [inst, model] of [['chief-of-staff', 'opus'], ['staffing', 'sonnet'], ['product-manager', 'opus'], ['delivery-lead', 'sonnet'], ['progress-observer', 'haiku'], ['spike-researcher', 'sonnet'], ['builder-1', 'sonnet'], ['builder-2', 'sonnet']]) {
    registerInstance(root, { instance: inst, session_id: inst, host: 'pc', model, role_dir: '/x', now });
  }
  const { execFileSync } = require('child_process');
  const out = execFileSync(process.execPath, [path.join(__dirname, 'team-status.js'), '--project', root], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  assert.ok(out.includes('No drift.'));
  assert.ok(out.includes('Operator inputs pending a record: 1 (in-pc-000001)'), out);
  assert.ok(out.includes('Operator entries unpublished: 0'), out);
});

test('a configured staleness_hours of 0 stays 0, like the bd guard', () => {
  const root = scratchProject();
  const file = path.join(root, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(file, 'utf8'));
  team.budget.staleness_hours = 0;
  fs.writeFileSync(file, JSON.stringify(team));
  const probe = teamStatus(root, { now: NOW });
  const instance = probe.rows[0].instance;
  const role = probe.rows[0].role;
  registerInstance(root, { instance, role, host: probe.rows[0].host, model: probe.rows[0].model, session_id: 's1', now: '2026-10-12T11:59:00Z' });
  const s = teamStatus(root, { now: NOW });
  assert.equal(s.rows.find((r) => r.instance === instance).state, 'stale');
});

test('I6: a retired role stays listed but is never missing or drift, and prepare-role refuses it', () => {
  const root = scratchProject();
  const file = path.join(root, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(file, 'utf8'));
  team.roles.find((r) => r.id === 'spike-researcher').retired = true;
  fs.writeFileSync(file, JSON.stringify(team));
  const now = new Date().toISOString();
  for (const [inst, model] of [['chief-of-staff', 'opus'], ['staffing', 'sonnet'], ['product-manager', 'opus'], ['delivery-lead', 'sonnet'], ['progress-observer', 'haiku'], ['builder-1', 'sonnet'], ['builder-2', 'sonnet']]) {
    registerInstance(root, { instance: inst, session_id: inst, host: 'pc', model, role_dir: '/x', now });
  }
  const s = teamStatus(root, { bdCheck: () => true });
  assert.equal(s.rows.find((r) => r.instance === 'spike-researcher').state, 'retired');
  assert.deepEqual(s.drift.missing, []);
  assert.ok(renderStatus(s).includes('No drift.'));
  const { execFileSync } = require('child_process');
  const out = execFileSync(process.execPath, [path.join(__dirname, 'team-status.js'), '--project', root], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  assert.ok(out.includes('| spike-researcher | spike-researcher | pc | sonnet |  | retired |'), out);
  const { validateManifest } = require('./lib/manifest.js');
  const hosts = JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'team', 'hosts.json'), 'utf8'));
  assert.deepEqual(validateManifest(team, hosts), []);
  assert.ok(validateManifest({ ...team, roles: team.roles.map((r) => (r.id === 'staffing' ? { ...r, retired: 'yes' } : r)) }, hosts).some((p) => /non-boolean "retired"/.test(p)));
  const { prepareRole } = require('./prepare-role.js');
  assert.throws(() => prepareRole({ projectRoot: root, instance: 'spike-researcher', teamDir: fs.mkdtempSync(path.join(os.tmpdir(), 'team-')), pluginRoot: path.join(__dirname, '..'), user: 't' }), /retired/);
});

test('A5: /delivery:team says how to change a model, and warns on a model name it does not know', () => {
  const root = scratchProject();
  const file = path.join(root, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(file, 'utf8'));
  team.roles[0].model = 'claude-opus-9';
  fs.writeFileSync(file, JSON.stringify(team));
  const text = renderStatus(teamStatus(root, { now: NOW, staleHours: 2, bdCheck: () => true }));
  assert.ok(text.includes('To change a model: edit roles[].model in .delivery/team/team.json, rerun prepare-role for that instance, restart its session.'));
  assert.match(text, /Warning: team.json: role "chief-of-staff" has model "claude-opus-9"/);
});

test('Copilot: when the unpublished count is not available, the status says why instead of a bare 0', () => {
  const log = require('./lib/operator-log.js');
  const root = scratchProject(); // not a git repository: the records are local only
  const tr = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'status-tr-')), 't.jsonl');
  fs.writeFileSync(tr, JSON.stringify({ type: 'user', origin: { kind: 'human' }, promptSource: 'typed', promptId: 'p1', uuid: 'u1', timestamp: '2026-10-13T10:00:00.000Z', sessionId: 's', message: { role: 'user', content: 'Ship it.' } }) + '\n');
  log.syncTranscript({ projectRoot: root, transcriptPath: tr, sessionId: 's', instance: 'chief-of-staff', role: 'chief-of-staff', host: 'pc' });
  const s = teamStatus(root, { now: NOW, staleHours: 2, bdCheck: () => true, host: 'pc' });
  assert.equal(s.operator.unpublished_reason, 'not a git repository');
  assert.ok(renderStatus(s, root).includes('Operator entries unpublished: 0 (not a git repository: the records stay on this host)'));
});

test('1a: warnings over 24 h head the status; counts and story states use merged / deployed / verified, with the unverified cap', () => {
  const root = scratchProject();
  const W = require('./lib/warnings.js');
  W.record(root, { kind: 'mechanism', rule: 'R-10', bead: 'ex-wxy-6', detail: 'criterion 1 names a mechanism', instance: 'builder-1', now: '2026-10-11T08:01:00Z' });
  W.record(root, { kind: 'probe', rule: 'R-10', bead: 'ex-wxy-7', detail: 'no probe', instance: 'builder-1', now: NOW });
  const story = (id, state) => shipped({ id, status: id === 'ex-469' ? 'closed' : 'open', labels: ['story'], metadata: { area: 'collection' } }, state);
  const s = teamStatus(root, { now: NOW, staleHours: 2, bdCheck: () => true, storyBeads: () => ['469', '470', '471'].map((n) => story(`ex-${n}`, 'merged')).concat([story('ex-478', 'deployed'), story('ex-1', 'verified')]) });
  const text = renderStatus(s);
  assert.ok(text.startsWith('Warnings unacknowledged over 24 h: 1'), text.slice(0, 80));
  assert.match(text, /- w-builder-1-[a-z0-9]+ R-10 ex-wxy-6/);
  assert.match(text, /Warnings open: 2 \(mechanism 1, probe 1\); acknowledged: 0/);
  assert.match(text, /Stories: merged 3, deployed 1, verified 1/);
  assert.match(text, /area collection has 4 merged-but-unverified stories \(cap 2\)/);
});

// team-runtime-27: the free session places on this host. A process list with role servers (capacity 1),
// a front door (capacity 32), a wrapper shell that only names a server, and the open sessions with the
// server each runs under; nothing here is read from the machine.
const HC = require('./lib/host-capacity.js');
const CLAUDE = '/opt/tools/bin/claude';
const roleServer = (pid, name) => `${pid} ${CLAUDE} remote-control --name ${name} --spawn same-dir --capacity 1`;
function placesOn(lines, open, { host = 'pc', frontDoorDir = null } = {}) {
  const ps = () => lines.join('\n');
  const live = open.map(([sid, server]) => ({ sessionId: sid, pid: sid }));
  const serverOf = (pid) => { const o = open.find(([sid]) => sid === pid); return o ? { pid: o[1] } : null; };
  return (team) => HC.teamPlaces(team, { host, ps, live, serverOf, cwdOf: (pid) => `/w/${pid}`, frontDoorDir });
}

test('no free place prints the plain sentence', () => {
  const root = scratchProject();
  const ps = [roleServer(11, 'a@t'), roleServer(12, 'b@t'), roleServer(13, 'c@t'), `14 bash -c exec ${CLAUDE} remote-control --capacity 1`];
  const s = teamStatus(root, { now: NOW, staleHours: 2, host: 'pc', places: placesOn(ps, [[21, 11], [22, 12], [23, 13]]) });
  const text = renderStatus(s);
  assert.match(text, /^Places on pc \(where a session can start from the Claude app\):$/m);
  for (const n of ['a@t', 'b@t', 'c@t']) assert.match(text, new RegExp(`^\\| ${n} \\| /w/\\d+ \\| role \\| 1 of 1 \\|$`, 'm'));
  assert.ok(!text.includes('| 14 |'), 'a wrapper shell is not a server');
  assert.match(text, /^pc: 3 of 3 places used, 0 free for sessions started from the Claude app$/m);
  // the role sessions against the owner's limit, on a line of its own (the wrapper shell is not counted)
  assert.match(text, /^Role sessions on pc: 3 running; the limit is 8 \(budget\.role_servers_cap in team\.json, default\)$/m);
  assert.ok(text.includes('No place is free on pc: every session place is in use, so a session cannot be started from the Claude app there. Stop an idle role session (start.js --migrate shows which), or install the front door (start.js --migrate --apply).'), text);
  // the other host of the team is named, never counted from here
  assert.match(text, /^Places on buildbox: not read from here/m);
});

test('front door places count as free', () => {
  const root = scratchProject();
  const ps = [`31 ${CLAUDE} remote-control --name front-door@pc --spawn worktree --capacity 32`, roleServer(32, 'a@t')];
  const s = teamStatus(root, { now: NOW, staleHours: 2, host: 'pc', places: placesOn(ps, [[41, 31], [42, 31], [43, 32]], { frontDoorDir: '/w/31' }) });
  const text = renderStatus(s);
  assert.match(text, /^\| front-door@pc \| \/w\/31 \| front-door \| 2 of 32 \|$/m);
  assert.match(text, /^\| a@t \| \/w\/32 \| role \| 1 of 1 \|$/m);
  assert.match(text, /^pc: 3 of 33 places used, 30 free for sessions started from the Claude app$/m);
  // 30 free places is not room for 30 role sessions: the limit stands beside it, labelled apart, and the
  // front door is not one of the role sessions it counts
  assert.match(text, /^Role sessions on pc: 1 running; the limit is 8 \(budget\.role_servers_cap in team\.json, default\)$/m);
  assert.ok(!text.includes('No place is free'), text);
  // a server started without --capacity takes remote-control's own 32, and is neither role nor front door
  const plain = HC.hostPlaces({ host: 'pc', ps: () => `51 ${CLAUDE} remote-control --name x@t`, live: [], serverOf: () => null, cwdOf: () => '/w' });
  assert.deepEqual(plain.rows.map((r) => [r.kind, r.used, r.allowed]), [['other', 0, 32]]);
});

test('unreadable host read is not zero free', () => {
  const root = scratchProject();
  const cases = {
    'ps fails': (team) => HC.teamPlaces(team, { host: 'pc', ps: () => { throw new Error('ps: not found'); }, live: [] }),
    'ps empty': (team) => HC.teamPlaces(team, { host: 'pc', ps: () => '', live: [] }),
    'sessions unreadable': (team) => HC.teamPlaces(team, { host: 'pc', ps: () => roleServer(11, 'a@t'), live: null }),
    'a session server unreadable': (team) => HC.teamPlaces(team, { host: 'pc', ps: () => roleServer(11, 'a@t'), live: [{ sessionId: 's', pid: 9 }], serverOf: () => ({ unreadable: 'no /proc' }) }),
  };
  for (const [why, places] of Object.entries(cases)) {
    const text = renderStatus(teamStatus(root, { now: NOW, staleHours: 2, host: 'pc', places }));
    assert.match(text, /^Places on pc: could not be read \(.+\)$/m, why);
    assert.ok(!/0 free|of \d+ places used/.test(text), `${why}: ${text}`);
  }
  // nor does the briefing count it
  assert.deepEqual(HC.briefLines([{ host: 'pc', unreadable: 'x' }]), ['pc: the free places could not be read.']);
});

// jpqb.3.1: free places count sessions started from the Claude app; the role sessions that may still start
// are bounded by the owner's limit, which is shown beside them and read from the same process list
test('the role-session limit is shown apart from the free places', () => {
  const root = scratchProject();
  const file = path.join(root, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(file, 'utf8'));
  team.budget = { ...(team.budget || {}), role_servers_cap: 3 };
  fs.writeFileSync(file, JSON.stringify(team));
  const ps = [`31 ${CLAUDE} remote-control --name front-door@pc --capacity 32`, roleServer(11, 'a@t'), roleServer(12, 'b@t')];
  const text = renderStatus(teamStatus(root, { now: NOW, staleHours: 2, host: 'pc', places: placesOn(ps, [[41, 11], [42, 12]]) }));
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.startsWith('pc: '));
  assert.equal(lines[at], 'pc: 2 of 34 places used, 32 free for sessions started from the Claude app');
  assert.equal(lines[at + 1], 'Role sessions on pc: 3 running; the limit is 3 (budget.role_servers_cap in team.json, set there); at the limit, no other role session can start');
});

test('an unreadable role count prints could not be read, never a number', () => {
  const root = scratchProject();
  for (const ps of [() => { throw new Error('ps: not found'); }, () => '']) {
    const text = renderStatus(teamStatus(root, { now: NOW, staleHours: 2, host: 'pc', places: (team) => HC.teamPlaces(team, { host: 'pc', ps, live: [] }) }));
    const line = text.split('\n').find((l) => l.startsWith('Role sessions on pc: '));
    assert.match(line, /^Role sessions on pc: could not be read \(.+\); the limit is set by budget\.role_servers_cap in team\.json$/);
    assert.ok(!/running|\b\d+ running|the limit is \d/.test(line), line);
  }
  // the places read can fail on the session list while the role count still reads: each says its own
  const text = renderStatus(teamStatus(root, { now: NOW, staleHours: 2, host: 'pc', places: (team) => HC.teamPlaces(team, { host: 'pc', ps: () => roleServer(11, 'a@t'), live: null }) }));
  assert.match(text, /^Places on pc: could not be read \(.+\)$/m);
  assert.match(text, /^Role sessions on pc: 1 running; the limit is 8 /m);
});

// team-runtime-28 c5: the front door shows in the places table with its capacity and free places, told by its
// directory (its --name is the host's), and is not in the role count beside it
test('front door shows in places', () => {
  const root = scratchProject();
  const ps = [`31 ${CLAUDE} remote-control --name pc --spawn worktree --capacity 4`, roleServer(11, 'a@t')];
  const places = (team) => HC.teamPlaces(team, { host: 'pc', ps: () => ps.join('\n'), live: [{ sessionId: 's1', pid: 41 }, { sessionId: 's2', pid: 42 }], serverOf: (pid) => ({ 41: { pid: 31 }, 42: { pid: 11 } }[pid] || null), cwdOf: (pid) => `/w/${pid}`, frontDoorDir: '/w/31' });
  const text = renderStatus(teamStatus(root, { now: NOW, staleHours: 2, host: 'pc', places }));
  assert.match(text, /^\| pc \| \/w\/31 \| front-door \| 1 of 4 \|$/m);
  assert.match(text, /^\| a@t \| \/w\/11 \| role \| 1 of 1 \|$/m);
  assert.match(text, /^pc: 2 of 5 places used, 3 free for sessions started from the Claude app$/m);
  assert.match(text, /^Role sessions on pc: 1 running; the limit is 8 /m);
});

// chief-of-staff-16: a product onboarded by a Chief of Staff has its own Chief of Staff role retired with
// served_by naming the project whose Chief of Staff answers for it. Status names that project, never
// reports the role missing, and warns when nothing there answers.
test('chief-of-staff-16: a retired Chief of Staff with served_by reads "served by <project>"; a home with none warns', () => {
  const home = scratchProject();
  const homeTeamFile = path.join(home, '.delivery', 'team', 'team.json');
  const homeTeam = JSON.parse(fs.readFileSync(homeTeamFile, 'utf8'));
  homeTeam.project = 'home-intelligence';
  fs.writeFileSync(homeTeamFile, JSON.stringify(homeTeam));
  const product = (servedBy) => {
    const root = scratchProject();
    const file = path.join(root, '.delivery', 'team', 'team.json');
    const team = JSON.parse(fs.readFileSync(file, 'utf8'));
    team.roles = team.roles.map((r) => (r.id === 'chief-of-staff' ? { ...r, retired: true, ...(servedBy ? { served_by: servedBy } : {}) } : r));
    fs.writeFileSync(file, JSON.stringify(team));
    return root;
  };
  const cosRow = (s) => s.rows.find((r) => r.instance === 'chief-of-staff');
  // served by a home whose Chief of Staff runs: named, nothing missing on its account, no warning
  const ok = teamStatus(product(home), { now: NOW, staleHours: 2, bdCheck: () => true });
  assert.equal(cosRow(ok).state, 'served by home-intelligence');
  assert.ok(!ok.drift.missing.includes('chief-of-staff'));
  assert.ok(!ok.warnings.some((w) => /served by/.test(w)), ok.warnings.join('\n'));
  assert.ok(renderStatus(ok).includes('| chief-of-staff | chief-of-staff | pc | opus |  | served by home-intelligence |'), renderStatus(ok));
  // served by a folder with no manifest: a warning that names it
  const gone = path.join(os.tmpdir(), `no-such-home-${process.pid}`);
  const g = teamStatus(product(gone), { now: NOW, staleHours: 2, bdCheck: () => true });
  assert.ok(!g.drift.missing.includes('chief-of-staff'));
  assert.ok(g.warnings.some((w) => w.startsWith(`chief-of-staff is served by ${gone}, which has no readable team manifest`) && /no Chief of Staff answers for this product/.test(w)), g.warnings.join('\n'));
  assert.match(renderStatus(g), /Warning: chief-of-staff is served by \S+, which has no readable team manifest/);
  // served by a home whose own Chief of Staff is retired: a warning that names it
  const retiredHome = product(null);
  const r = teamStatus(product(retiredHome), { now: NOW, staleHours: 2, bdCheck: () => true });
  assert.ok(r.warnings.some((w) => /served by \S+ \(\S+\), whose Chief of Staff is retired or absent: no Chief of Staff answers for this product/.test(w)), r.warnings.join('\n'));
  // retired with no served_by: as before
  const plain = teamStatus(product(null), { now: NOW, staleHours: 2, bdCheck: () => true });
  assert.equal(cosRow(plain).state, 'retired');
  assert.ok(!plain.warnings.some((w) => /served by/.test(w)));
});

test('with --project, the tracker read is that project\'s own, whatever tracker the calling role session names', () => {
  const [mine, other, empty] = [scratchProject(), scratchProject(), scratchProject()];
  const tracker = (root, id) => {
    fs.mkdirSync(path.join(root, '.beads'));
    fs.writeFileSync(path.join(root, '.beads', 'fake-store.json'), JSON.stringify({ deps: [], issues: { [id]: { id, title: id, type: 'task', status: 'open', labels: ['story', 'state-merged'], metadata: { merged_pr: '1' } } } }));
  };
  tracker(mine, 'mine-1');
  tracker(other, 'other-1');
  const env = { ...process.env, PATH: `${path.join(__dirname, 'testing')}${path.delimiter}${process.env.PATH}`, BD_FAKE_STORE: 'beads-dir', DELIVERY_CLAUDE_BIN: '/nonexistent', DELIVERY_PROJECT_ROOT: mine, BEADS_DIR: path.join(mine, '.beads') };
  const run = (root, e = env) => require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'team-status.js'), '--project', root], { encoding: 'utf8', env: e }).stdout;
  const seen = run(other);
  assert.match(seen, /other-1/, seen);
  assert.doesNotMatch(seen, /mine-1/);
  assert.doesNotMatch(run(empty), /mine-1/, 'a project with no tracker shows none, not the caller\'s');
  assert.match(run(mine), /mine-1/);
  // the caller's own project keeps a tracker its owner put elsewhere
  const { bdEnv } = require('./lib/bd.js');
  assert.equal(bdEnv(mine, { DELIVERY_PROJECT_ROOT: mine, BEADS_DIR: '/custom/beads' }).BEADS_DIR, '/custom/beads');
  assert.equal(bdEnv(other, { DELIVERY_PROJECT_ROOT: mine, BEADS_DIR: '/custom/beads' }).BEADS_DIR, path.join(other, '.beads'));
});

// a project with stops, stories and a waiting review, where every program the status starts is a stand-in that logs itself
function statusHost({ stops = 6 } = {}) {
  const { memBd, addRow } = require('./testing/gate-fixture.js');
  const root = scratchProject();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'status-'));
  const bd = memBd(Array.from({ length: stops }, (_, i) => ({ id: `s-${i}`, title: `story ${i}`, status: 'closed', labels: ['story'], metadata: { story: String(i), area: `area${i}` } })));
  for (const id of bd.beads.keys()) addRow(root, bd, id, { type: 'row', criterion: 'c', result: 'fail', by: 'reality-checker' });
  fs.writeFileSync(path.join(root, '.delivery', 'goal.json'), JSON.stringify({ fields: { pause_triggers: [...bd.beads.keys()].map((id) => ({ trigger: `andon:ev-${id}-1`, value: 'x' })) } }));
  fs.mkdirSync(path.join(root, '.beads'));
  fs.writeFileSync(path.join(dir, 'beads.json'), JSON.stringify([...bd.beads.values()]));
  const program = (name, text) => fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  program('bd', `echo "$1" >> ${dir}/calls\ncase "$1" in where) echo ${root}/.beads;; ready) echo "[]";; *) cat ${dir}/beads.json;; esac`);
  program('claude', 'echo "[]"');
  program('gh', 'echo "[]"');
  const env = { ...process.env, PATH: `${dir}:/usr/bin:/bin`, DELIVERY_CLAUDE_BIN: path.join(dir, 'claude') };
  for (const k of ['BEADS_DIR', 'DELIVERY_ROLE', 'DELIVERY_PROJECT_ROOT']) delete env[k];
  return { root, dir, program, calls: () => fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').sort(), run: () => { const from = Date.now(); const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'team-status.js'), '--project', root], { encoding: 'utf8', env }); return { ...r, ms: Date.now() - from }; } };
}

test('the status asks bd three times, however many stops, stories and reviews the project has', () => {
  const h = statusHost({ stops: 30 });
  const r = h.run();
  assert.equal(r.stderr, '');
  assert.match(r.stdout, /area29/, 'every stop is read');
  assert.deepEqual(h.calls(), ['list', 'ready', 'where']);
});

test('a tracker that hangs costs one time limit: the rest is printed, and what was not read is said first', () => {
  const h = statusHost();
  h.program('bd', 'sleep 60');
  const r = h.run();
  assert.ok(r.ms < 20000, `${r.ms} ms`);
  assert.match(r.stdout, /^Not read: the work tracker \(bd: no answer within 10 s\)/m, r.stdout + r.stderr);
  assert.match(r.stdout, /Manifest/);
  assert.doesNotMatch(r.stdout, /bd is unreachable|bd unreachable/i);
  // one part of it alone
  h.program('bd', 'case "$1" in where) echo x;; ready) echo "Error: locked" >&2; exit 1;; *) cat ' + h.dir + '/beads.json;; esac');
  const half = h.run();
  assert.match(half.stdout, /Not read: what is ready in the work tracker \(bd ready: Error: locked\)/);
  assert.match(half.stdout, /area5/);
});

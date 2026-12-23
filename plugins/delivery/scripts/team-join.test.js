// scripts/team-join.test.js -- a role session registers itself on the roster with an explicit command,
// because the plugin registers no hook (0.44.0). Run with: scripts/testing/run-tests.js.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { spawnInSession, startInSession } = require('./testing/fake-procs.js');
const { teamStatus } = require('./team-status.js');
const { readRoster, ROSTER_REL } = require('./lib/roster.js');

const SCRIPT = path.join(__dirname, 'team-join.js');
const FIXTURE = path.join(__dirname, 'testing', 'manifest');
const PLUGIN_VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.claude-plugin', 'plugin.json'), 'utf8')).version;

// the project is named for its scratch directory, and its role folders are where it keeps them
// (<project>-team/<instance> beside it), so a stand-in session started in one is that role's
function scratch() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'team-join-'));
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  for (const f of ['team.json', 'hosts.json']) fs.copyFileSync(path.join(FIXTURE, f), path.join(root, '.delivery', 'team', f));
  const tj = path.join(root, '.delivery', 'team', 'team.json');
  fs.writeFileSync(tj, JSON.stringify({ ...JSON.parse(fs.readFileSync(tj, 'utf8')), project: path.basename(root) }, null, 2));
  return root;
}
function roleDir(root, instance, extra = {}) {
  const dir = path.join(path.dirname(root), `${path.basename(root)}-team`, instance);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.delivery-role.json'), JSON.stringify({ instance, role: instance.replace(/-\d+$/, ''), project_root: root, actor: `dev@pc/${instance}`, host: 'pc', model: 'opus', prepared_at: '2026-10-12T10:00:00Z', ...extra }));
  return dir;
}
function env(extra = {}) {
  const e = { ...process.env, ...extra };
  for (const k of Object.keys(e)) if (k.startsWith('DELIVERY_') || k === 'CLAUDE_CODE_SESSION_ID') delete e[k];
  return { ...e, ...extra };
}
// which role registers is read from the session above the command (lib/session-identity.js): a command run in a
// role folder runs under a stand-in Claude Code session started there (testing/fake-procs.js), unless session names
// another folder (the session's own) or null (no session above)
const isRoleDir = (d) => fs.existsSync(path.join(d, '.delivery-role.json'));
function run(cwd, extra = {}, args = ['register'], { session = isRoleDir(cwd) ? cwd : null, cmd = {} } = {}) {
  const vars = Object.entries(cmd).map(([k, v]) => `${k}=${v}`);
  return session ? spawnInSession(session, 'env', [...vars, process.execPath, SCRIPT, ...args], { cmdCwd: cwd, env: env(extra) })
    : spawnSync('env', [...vars, process.execPath, SCRIPT, ...args], { cwd, env: env(extra), encoding: 'utf8' });
}
const rosterText = (root) => { try { return fs.readFileSync(path.join(root, ROSTER_REL), 'utf8'); } catch (e) { return null; } };

test('register writes this session\'s entry and team-status shows it live', () => {
  const root = scratch();
  const dir = roleDir(root, 'chief-of-staff');
  const r = run(dir, { CLAUDE_CODE_SESSION_ID: 'sess-1' });
  assert.equal(r.status, 0, r.stderr);
  const e = readRoster(root).instances['chief-of-staff'];
  assert.equal(e.session_id, 'sess-1');
  assert.equal(e.plugin_version, PLUGIN_VERSION);
  assert.equal(e.host, 'pc');
  assert.equal(e.model, 'opus');
  assert.equal(fs.realpathSync(e.role_dir), fs.realpathSync(dir));
  assert.ok(Date.now() - Date.parse(e.last_seen) < 60e3 && Date.now() - Date.parse(e.joined_at) < 60e3);
  const row = teamStatus(root).rows.find((x) => x.instance === 'chief-of-staff');
  assert.equal(row.state, 'live');
  assert.equal(row.session_id, 'sess-1');
  assert.match(r.stdout, /chief-of-staff/);
});

test('register is idempotent: joined_at stays, last_seen moves, one entry', () => {
  const root = scratch();
  const dir = roleDir(root, 'builder-1');
  run(dir, { CLAUDE_CODE_SESSION_ID: 's' });
  const first = readRoster(root).instances['builder-1'];
  fs.writeFileSync(path.join(root, ROSTER_REL), JSON.stringify({ instances: { 'builder-1': { ...first, joined_at: '2026-01-01T00:00:00.000Z', last_seen: '2026-01-01T00:00:00.000Z' } } }));
  assert.equal(run(dir, { CLAUDE_CODE_SESSION_ID: 's2' }).status, 0);
  const roster = readRoster(root);
  assert.deepEqual(Object.keys(roster.instances), ['builder-1']);
  assert.equal(roster.instances['builder-1'].joined_at, '2026-01-01T00:00:00.000Z');
  assert.equal(roster.instances['builder-1'].session_id, 's2');
  assert.ok(Date.now() - Date.parse(roster.instances['builder-1'].last_seen) < 60e3);
});

test('a directory that is not a role directory is refused and the roster is untouched', () => {
  const root = scratch();
  const plain = path.join(root, 'plain');
  fs.mkdirSync(plain);
  const before = rosterText(root);
  const r = run(plain, { CLAUDE_CODE_SESSION_ID: 'x' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not a role directory/);
  assert.equal(rosterText(root), before);
  assert.equal(rosterText(root), null);
});

test('refuses when there is no session id, an instance not in the manifest, or another instance\'s env', () => {
  const root = scratch();
  const dir = roleDir(root, 'builder-1');
  let r = run(dir, {});
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /CLAUDE_CODE_SESSION_ID/);
  const ghost = roleDir(root, 'wizard');
  r = run(ghost, { CLAUDE_CODE_SESSION_ID: 'x' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /wizard is not an instance in the team\.json/);
  assert.equal(rosterText(root), null);
});

test('the session\'s own folder decides, from any directory', () => {
  const root = scratch();
  const dir = roleDir(root, 'staffing');
  const r = run(root, { CLAUDE_CODE_SESSION_ID: 's', DELIVERY_ROLE: 'staffing', DELIVERY_ROLE_DIR: dir }, ['register'], { session: dir });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(readRoster(root).instances.staffing);
});

// 0.65.24: the roster's session for a role is the one the watchdog wakes for it. A builder's session that runs the
// command in the Chief of Staff's folder, with its variables or with every role variable blank, registers only
// itself; a session in no role folder, or no session, registers nothing.
test('a session registers only its own role, whatever folder and role variables its command names', () => {
  const root = scratch();
  const cos = roleDir(root, 'chief-of-staff');
  const builder = roleDir(root, 'builder-1');
  const claims = [{ DELIVERY_ROLE: 'chief-of-staff', DELIVERY_ROLE_DIR: cos }, { DELIVERY_ROLE: '', DELIVERY_ROLE_DIR: '', DELIVERY_ROLE_ID: '', DELIVERY_PROJECT_ROOT: '' }];
  for (const cmd of claims) {
    const r = run(cos, { CLAUDE_CODE_SESSION_ID: 'sess-builder', DELIVERY_ROLE: 'builder-1', DELIVERY_ROLE_DIR: builder }, ['register'], { session: builder, cmd });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^registered builder-1 /);
  }
  assert.deepEqual(Object.keys(readRoster(root).instances), ['builder-1']);
  // a Claude Code session in no role folder, and no session, claiming the Chief of Staff
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'team-join-plain-'));
  for (const session of [plain, null]) {
    const r = run(cos, { CLAUDE_CODE_SESSION_ID: 'sess-x' }, ['register'], { session, cmd: claims[0] });
    assert.notEqual(r.status, 0, r.stdout);
    assert.match(r.stderr, /nothing was registered/);
  }
  assert.equal(readRoster(root).instances['chief-of-staff'], undefined, 'the Chief of Staff was never registered');
});

test('two roles registering at once both land, under the roster lock', async () => {
  const root = scratch();
  const names = ['chief-of-staff', 'staffing', 'builder-1', 'builder-2'];
  const codes = await Promise.all(names.map((n) => new Promise((resolve) => {
    const p = startInSession(roleDir(root, n), process.execPath, [SCRIPT, 'register'], { env: env({ CLAUDE_CODE_SESSION_ID: `s-${n}` }) });
    p.on('close', resolve);
  })));
  assert.deepEqual(codes, [0, 0, 0, 0]);
  assert.deepEqual(Object.keys(readRoster(root).instances).sort(), [...names].sort());
});

test('a registered role is a known, recently active session for the watchdog, not a stale one', () => {
  const root = scratch();
  run(roleDir(root, 'builder-1'), { CLAUDE_CODE_SESSION_ID: 's' });
  const WD = require('./lib/watchdog.js');
  const s = WD.sessions(root, { rows: () => [] }).find((x) => x.instance === 'builder-1');
  assert.equal(s.session, 's');
  assert.ok(Date.now() - s.lastActive < 60e3, 'last_seen counts as activity');
  assert.equal(teamStatus(root).drift.stale.length, 0);
});

// a scratch Claude config directory holding one session's transcript, as Claude Code names it
function transcriptFor(id, mtimeMs) {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'team-join-cfg-'));
  const dir = path.join(cfg, 'projects', '-some-role-dir');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, '{}\n');
  if (mtimeMs) fs.utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
  return { cfg, file };
}
const AGED = '2026-10-12T08:00:00.000Z'; // 3 h before NOW below
const NOW = '2026-10-12T11:00:00Z';
function ageEntry(root, instance, extra = {}) {
  const roster = readRoster(root);
  roster.instances[instance] = { ...roster.instances[instance], last_seen: AGED, joined_at: AGED, ...extra };
  fs.writeFileSync(path.join(root, ROSTER_REL), JSON.stringify(roster));
}

test('register records the session\'s own transcript path', () => {
  const root = scratch();
  const t = transcriptFor('11111111-aaaa-bbbb-cccc-222222222222');
  const r = run(roleDir(root, 'builder-1'), { CLAUDE_CODE_SESSION_ID: '11111111-aaaa-bbbb-cccc-222222222222', CLAUDE_CONFIG_DIR: t.cfg });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readRoster(root).instances['builder-1'].transcript_path, t.file);
});

test('last_seen 3 h old with a fresh transcript stays live; without one it is stale (documented)', () => {
  const root = scratch();
  const t = transcriptFor('11111111-aaaa-bbbb-cccc-222222222222', Date.parse(NOW) - 5 * 60e3);
  run(roleDir(root, 'builder-1'), { CLAUDE_CODE_SESSION_ID: '11111111-aaaa-bbbb-cccc-222222222222', CLAUDE_CONFIG_DIR: t.cfg });
  run(roleDir(root, 'builder-2'), { CLAUDE_CODE_SESSION_ID: 'short' });
  ageEntry(root, 'builder-1');
  ageEntry(root, 'builder-2');
  const rows = Object.fromEntries(teamStatus(root, { now: NOW, staleHours: 2 }).rows.map((x) => [x.instance, x.state]));
  assert.equal(rows['builder-1'], 'live');
  assert.equal(rows['builder-2'], 'stale', 'no transcript: last_seen alone decides');
  // a transcript path that is gone falls back to last_seen
  ageEntry(root, 'builder-1', { transcript_path: path.join(root, 'gone.jsonl') });
  assert.equal(teamStatus(root, { now: NOW, staleHours: 2 }).rows.find((x) => x.instance === 'builder-1').state, 'stale');
});

test('the watchdog does not nudge a working session whose transcript is fresh, though last_seen is old', () => {
  const root = scratch();
  const now = Date.parse(NOW);
  const t = transcriptFor('11111111-aaaa-bbbb-cccc-222222222222', now - 5 * 60e3);
  run(roleDir(root, 'builder-1'), { CLAUDE_CODE_SESSION_ID: '11111111-aaaa-bbbb-cccc-222222222222', CLAUDE_CONFIG_DIR: t.cfg });
  ageEntry(root, 'builder-1');
  const WD = require('./lib/watchdog.js');
  const list = WD.sessions(root, { rows: () => [] });
  const beads = [{ id: 'ex-1', status: 'in_progress', assignee: 'dev@pc/builder-1', updated_at: new Date(now - 3 * 3600e3).toISOString() }];
  assert.ok(now - list.find((x) => x.instance === 'builder-1').lastActive < 10 * 60e3);
  assert.deepEqual(WD.stalls({ beads, ready: beads, now: NOW, sessions: list }).stalls, []);
  // the same session with no transcript is the stalled one the watchdog should name
  ageEntry(root, 'builder-1', { transcript_path: undefined });
  const quiet = WD.stalls({ beads, ready: beads, now: NOW, sessions: WD.sessions(root, { rows: () => [] }) }).stalls;
  assert.ok(quiet.length > 0);
});

test('no argument or an unknown one prints usage and writes nothing', () => {
  const root = scratch();
  const dir = roleDir(root, 'builder-1');
  assert.equal(run(dir, { CLAUDE_CODE_SESSION_ID: 's' }, []).status, 2);
  assert.equal(run(dir, { CLAUDE_CODE_SESSION_ID: 's' }, ['nope']).status, 2);
  assert.equal(rosterText(root), null);
});

test('hooks.json still registers only the ledger recorder: no hook registers the session', () => {
  const j = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'hooks', 'hooks.json'), 'utf8'));
  assert.deepEqual(Object.keys(j.hooks).sort(), ['PostToolUse', 'PostToolUseFailure']);
  const all = JSON.stringify(j);
  assert.ok(!/role-session-start|SessionStart|team-join/.test(all));
  const cmds = [...all.matchAll(/hooks\/scripts\/([\w.-]+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(cmds)], ['record-invocation.js']);
});

test('no shipped skill or script header says a hook registers the session', () => {
  const root = path.join(__dirname, '..');
  const files = ['skills/team/SKILL.md', 'skills/join/SKILL.md', 'scripts/prepare-role.js', 'docs/reference.md', 'docs/quickstart.md'];
  for (const f of files) {
    const text = fs.readFileSync(path.join(root, f), 'utf8');
    assert.ok(!/SessionStart hook (already )?(registers|did not run|restores|makes sure)/i.test(text), `${f} still says a hook registers the role`);
    assert.ok(!/SessionStart hook does the rest/.test(text), f);
  }
  for (const f of ['skills/team/SKILL.md', 'skills/join/SKILL.md', 'docs/reference.md', 'docs/quickstart.md']) {
    assert.ok(fs.readFileSync(path.join(root, f), 'utf8').includes('team-join.js'), `${f} names the register command`);
  }
});

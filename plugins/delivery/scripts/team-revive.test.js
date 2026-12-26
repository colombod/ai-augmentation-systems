// scripts/team-revive.test.js — the team's missing role sessions come back on the owner's Remote Control
// links while work is in flight (dec-chief-of-staff-000279): the rules with injected sessions, beads, pull
// requests and spawn (never a real claude), the guards both ways, the roster's remote id, the role that may start, and
// the watchdog run that calls it.
require('./testing/role-env.js').clearRoleEnv();
process.env.TZ = 'UTC';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const TR = require('./team-revive.js');
const R = require('./lib/team-revive.js');
const RO = require('./lib/roster.js');
const watchdog = require('./watchdog.js');
const SD = require('./lib/service-directory.js');
const { fakeDirectory } = require('./testing/fake-service-directory.js');

// revive() reads the process this runs in as well as what a caller passes: the tests run from a directory
// that is no role directory, with no role in the environment, and put both back after.
const ROLE_VARS = ['DELIVERY_ROLE', 'DELIVERY_ROLE_ID', 'DELIVERY_ROLE_DIR'];
const savedCwd = process.cwd();
const savedRole = Object.fromEntries(ROLE_VARS.map((k) => [k, process.env[k]]));
process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'revive-test-cwd-')));
for (const k of ROLE_VARS) delete process.env[k];
test.after(() => { process.chdir(savedCwd); for (const k of ROLE_VARS) { if (savedRole[k] === undefined) delete process.env[k]; else process.env[k] = savedRole[k]; } });

const T0 = '2026-11-04T09:00:00Z';
const H = 3600e3;
const iso = (t) => new Date(t).toISOString();

// a project with three roles: two on this host (pc), one on another (cloud); role directories prepared
function project({ mode, roles } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'revive-'));
  const root = path.join(base, 'ex');
  const teamDir = path.join(base, 'ex-team');
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  const team = { project: 'ex', prefix: 'ex', bd_host: 'pc', ...(mode !== undefined ? { permission_mode: mode } : {}),
    roles: roles || [{ id: 'chief-of-staff', host: 'pc' }, { id: 'builder', host: 'pc' }, { id: 'tech-writer', host: 'cloud' }] };
  fs.writeFileSync(path.join(root, '.delivery', 'team', 'team.json'), JSON.stringify(team));
  for (const r of team.roles) fs.mkdirSync(path.join(teamDir, r.id), { recursive: true });
  const config = path.join(base, 'claude-config');
  fs.mkdirSync(config, { recursive: true });
  // every role folder holds the plugin at one version, as the version gate (lib/team-versions.js) reads it
  require('./testing/installs.js').writeInstalls(config, team.roles.map((r) => path.join(teamDir, r.id)));
  return { root, team, dir: (i) => path.join(teamDir, i), config };
}
const store = (beads) => ({ list: ({ status } = {}) => beads.filter((b) => !status || b.status === status) });
const failing = { list: () => { throw new Error('bd list: database unreachable'); } };
const BUSY = [{ id: 'ex-1', status: 'in_progress' }];
// a spawn that records its calls and hands out pids
function spawner() {
  const calls = [];
  const fn = (bin, args, opts) => { calls.push({ bin, args, ...opts }); return 4000 + calls.length; };
  return { calls, fn };
}
function run(p, argv, { beads = BUSY, live = [], prs = [], now = T0, spawn = spawner(), env = {}, who, alive = () => false, bd, pause } = {}) {
  const r = TR.main(argv, { cwd: p.root, env: { DELIVERY_HOST: 'pc', ...env }, now, bd: bd || store(beads), live, prs, alive, configDir: p.config, spawn: spawn.fn, pause, who: who || { root: p.root, team: p.team, roleId: null } });
  return { ...r, calls: spawn.calls };
}
const register = (p, instance, extra = {}) => RO.registerInstance(p.root, { instance, session_id: `sess-${instance}`, host: 'pc', model: 'opus', role_dir: p.dir(instance), now: extra.now || '2026-11-04T08:00:00Z', ...extra });
const pointer = (p, dir, sessionId) => {
  const d = path.join(p.config, 'projects', R.projectKey(dir));
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'bridge-pointer.json'), JSON.stringify({ sessionId, environmentId: 'env_1', source: 'standalone', pid: 1 }));
};

test('a missing role session with work in flight is started on a new Remote Control link, in its role directory, in the team mode', () => {
  const p = project({ mode: 'acceptEdits' });
  const r = run(p, ['start'], { live: [{ cwd: p.dir('chief-of-staff'), sessionId: 's-cos', name: 'chief-of-staff@ex' }], env: { BEADS_ACTOR: 'dev@pc/chief-of-staff', DELIVERY_ROLE_ID: 'chief-of-staff', CLAUDE_CODE_BRIDGE_OWNER_ORG_UUID: 'x', CLAUDE_CODE_SESSION_ACCESS_TOKEN: 'x', CLAUDE_CODE_SESSION_ID: 'parent' }, who: { root: p.root, team: p.team, roleId: 'chief-of-staff' } });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.calls.length, 1, 'only the missing builder on this host: the chief runs, tech-writer is on another host');
  const c = r.calls[0];
  assert.equal(c.bin, 'claude');
  // a server that stays up (same-dir, one session at a time), never --spawn session, which exits when its one session completes
  assert.deepEqual(c.args, ['remote-control', '--name', 'builder@ex', '--spawn', 'same-dir', '--capacity', '1', '--permission-mode', 'acceptEdits']);
  assert.equal(c.cwd, p.dir('builder'));
  // the new session answers as its own role, never as the session that started it
  assert.equal(c.env.DELIVERY_ROLE, 'builder');
  assert.equal(c.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, '220000');
  for (const k of ['BEADS_ACTOR', 'DELIVERY_ROLE_ID', 'CLAUDE_CODE_BRIDGE_OWNER_ORG_UUID', 'CLAUDE_CODE_SESSION_ACCESS_TOKEN', 'CLAUDE_CODE_SESSION_ID']) assert.equal(c.env[k], undefined, k);
  assert.match(c.logPath, /revive-builder-/);
  const rows = R.ledger(p.root);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].instance, 'builder');
  assert.equal(rows[0].pid, 4001);
  assert.deepEqual(rows[0].args, c.args);
  assert.match(r.out, /Started: builder \(pid 4001\)/);
  assert.match(r.out, /Running: chief-of-staff/);
  assert.doesNotMatch(r.out, /tech-writer/);
});

// team-runtime-26: the start pass counts the role servers this host runs, across all teams, adds each start
// it makes, and holds a start that would pass budget.role_servers_cap with the line and a held: capacity row
test('the start pass holds a role at the host role-session limit, and starts nothing without a count', () => {
  const capped = (cap, ps) => {
    const p = project();
    const team = { ...p.team, budget: { role_servers_cap: cap } };
    fs.writeFileSync(path.join(p.root, '.delivery', 'team', 'team.json'), JSON.stringify(team));
    const spawn = spawner();
    const r = TR.main(['start'], { cwd: p.root, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live: [], prs: [], alive: () => false, configDir: p.config, spawn: spawn.fn, ps, who: { root: p.root, team, roleId: null } });
    return { p, r, calls: spawn.calls, held: R.ledger(p.root).filter((x) => x.type === 'held' && x.held === 'capacity') };
  };
  // one other team's server runs and the limit is 2: the first missing role starts, the second is held
  const one = capped(2, () => '  1 /sbin/init\n  77 /usr/bin/claude remote-control --name x@other --spawn same-dir --capacity 1\n');
  assert.equal(one.r.code, 0, one.r.out);
  assert.deepEqual(one.calls.map((c) => c.cwd), [one.p.dir('chief-of-staff')], one.r.out);
  assert.deepEqual(one.held.map((x) => [x.instance, x.count, x.cap, x.from]), [['builder', 2, 2, 'team.json']]);
  assert.match(one.r.out, /Missing: builder \(no session in \S+\); held: Not started: this host runs 2 role servers and the limit is 2 \(budget\.role_servers_cap in team\.json, set there\); starting builder would make 3\. Stop one, or raise the limit\./);
  assert.match(one.r.out, /Started: chief-of-staff \(pid 4001\)/);
  // a process list that cannot be read: nothing starts, both are held and say why
  const none = capped(8, () => { throw new Error('ps: not found'); });
  assert.deepEqual(none.calls, []);
  assert.deepEqual(none.held.map((x) => x.instance), ['chief-of-staff', 'builder']);
  assert.match(none.r.out, /held: Not started: the role servers this host runs could not be counted \(the process list could not be read \(ps: not found\)\)/);
  // under the limit every missing role starts as before, with no held row
  const room = capped(8, () => '  1 /sbin/init\n');
  assert.equal(room.calls.length, 2);
  assert.deepEqual(room.held, []);
});

// jpqb.2.1: a role whose own server still runs in its role directory with no open session counts against
// its own start; held at the limit, the line names that server and says its stop frees the place
test('own server named when the start pass holds', () => {
  const p = project();
  const team = { ...p.team, budget: { role_servers_cap: 2 } };
  fs.writeFileSync(path.join(p.root, '.delivery', 'team', 'team.json'), JSON.stringify(team));
  const spawn = spawner();
  const ps = () => '  1 /sbin/init\n  77 /usr/bin/claude remote-control --name x@other --spawn same-dir --capacity 1\n  88 /usr/bin/claude remote-control --name builder@ex --spawn same-dir --capacity 1\n';
  const cwdOf = (pid) => (pid === 88 ? p.dir('builder') : '/elsewhere');
  const r = TR.main(['start'], { cwd: p.root, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live: [], prs: [], alive: () => false, configDir: p.config, spawn: spawn.fn, ps, cwdOf, who: { root: p.root, team, roleId: null } });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(spawn.calls, [], r.out);
  assert.match(r.out, /Missing: builder \(no session in \S+\); held: Not started: this host runs 2 role servers and the limit is 2 \(budget\.role_servers_cap in team\.json, set there\); starting builder would make 3\. One of them is builder's own Remote Control server \(pid 88\), running in its role directory with no open session, so it counts against its own start: stop it \(kill 88\) and builder starts in its place; or stop another, or raise the limit\./, r.out);
  // the chief has no server of its own among them: its held line names none
  assert.match(r.out, /Missing: chief-of-staff \(no session in \S+\); held: Not started: [^\n]*would make 3\. Stop one, or raise the limit\./, r.out);
});

test('a role session with a recorded Remote Control session is reattached to it with --session-id; claude\'s own pointer wins over the roster and is copied into it', () => {
  const p = project();
  register(p, 'builder', { remote_session_id: 'session_roster' });
  register(p, 'chief-of-staff');
  const a = run(p, ['start'], { live: [{ cwd: p.dir('chief-of-staff') }] });
  assert.deepEqual(a.calls[0].args, ['remote-control', '--name', 'builder@ex', '--session-id', 'session_roster', '--permission-mode', 'auto']);
  assert.match(a.out, /reattaching Remote Control session session_roster/);
  // claude's pointer for the directory names a newer link than the roster's
  const q = project();
  register(q, 'builder', { remote_session_id: 'session_roster' });
  pointer(q, q.dir('builder'), 'session_pointer');
  const b = run(q, ['start'], { live: [{ cwd: q.dir('chief-of-staff') }] });
  assert.deepEqual(b.calls[0].args.slice(3, 5), ['--session-id', 'session_pointer']);
  assert.equal(RO.readRoster(q.root).instances.builder.remote_session_id, 'session_pointer');
  // a check reads it and writes nothing
  pointer(q, q.dir('builder'), 'session_newer');
  run(q, ['check'], { live: [{ cwd: q.dir('chief-of-staff') }] });
  assert.equal(RO.readRoster(q.root).instances.builder.remote_session_id, 'session_pointer');
});

test('a reattach whose start exited at once never joined, and is not tried again: the next start makes a new link', () => {
  const p = project();
  register(p, 'builder', { remote_session_id: 'session_gone' });
  run(p, ['start'], { live: [{ cwd: p.dir('chief-of-staff') }] });
  R.record(p.root, { type: 'failed', at: T0, instance: 'builder', start_at: R.ledger(p.root)[0].at });
  const later = iso(Date.parse(T0) + H);
  const b = run(p, ['start'], { live: [{ cwd: p.dir('chief-of-staff') }], now: later });
  assert.deepEqual(b.calls[0].args.slice(3, 7), ['--spawn', 'same-dir', '--capacity', '1']);
  assert.match(b.out, /its reattach to session_gone never joined/);
});

// hjx.1.6.12: a reattach (--session-id) is claude's single-session mode, "exits when complete", so a role
// started that way ended after one task and waited an hour for the next start with its work left
test('a role whose server ended after its session ran is started again at once, on a server that stays up', () => {
  const live = (p) => [{ cwd: p.dir('chief-of-staff') }];
  const at = (min) => iso(Date.parse(T0) + min * 60e3);
  const p = project();
  register(p, 'builder', { remote_session_id: 'session_ok' });
  assert.deepEqual(run(p, ['start'], { live: live(p) }).calls[0].args.slice(3, 5), ['--session-id', 'session_ok']);
  // its session joined, did its task, and the single-session server exited: ten minutes on, not an hour
  RO.touchInstance(p.root, { instance: 'builder', now: at(1) });
  const again = run(p, ['start'], { live: live(p), now: at(10) });
  assert.equal(again.calls.length, 1, again.out);
  assert.deepEqual(again.calls[0].args.slice(3, 7), ['--spawn', 'same-dir', '--capacity', '1'], 'never a second reattach, which would end the same way');
  assert.match(again.out, /its reattach to session_ok ran and ended/);
  // a server that stays up but was stopped after its session ran is started again too, still not a reattach
  RO.touchInstance(p.root, { instance: 'builder', now: at(12) });
  const third = run(p, ['start'], { live: live(p), now: at(20) });
  assert.equal(third.calls.length, 1, third.out);
  assert.deepEqual(third.calls[0].args.slice(3, 7), ['--spawn', 'same-dir', '--capacity', '1']);
  // the other direction: a start whose session never joined is held for the hour
  const q = project();
  run(q, ['start'], { live: live(q) });
  const held = run(q, ['start'], { live: live(q), now: at(10) });
  assert.equal(held.calls.length, 0);
  assert.match(held.out, /Missing: builder .*held: started 2026-11-04 09:00 UTC/);
  // and the daily cap still bounds a server that runs and ends over and over
  const c = project({ roles: [{ id: 'builder', host: 'pc' }] });
  register(c, 'builder');
  let n = 0;
  for (let i = 0; i < 8; i++) {
    n += run(c, ['start'], { now: at(i * 10) }).calls.length;
    RO.touchInstance(c.root, { instance: 'builder', now: at(i * 10 + 1) });
  }
  assert.equal(n, 6, 'six starts a day');
});

// rv-190 with PR 186: a restart onto the installed plugin reattaches with --session-id, so the owner keeps
// the link and the conversation; that is claude's single-session mode, which ends after the task. The
// restart row is a reattach of that link, so the next start is a server that stays up, at once.
test('a session restarted onto the installed plugin that ran and ended is started again at once, on a server that stays up', () => {
  const at = (min) => iso(Date.parse(T0) + min * 60e3);
  const p = project({ roles: [{ id: 'builder', host: 'pc' }] });
  register(p, 'builder', { remote_session_id: 'session_x' });
  R.record(p.root, { type: 'restart', at: at(0), instance: 'builder', pid: 901, args: ['remote-control', '--name', 'builder@ex', '--session-id', 'session_x'], session_id: 'session_x', from: '0.1.0', to: '0.2.0', stopped: 900 });
  RO.touchInstance(p.root, { instance: 'builder', now: at(2) });
  const r = run(p, ['start'], { now: at(15) });
  assert.equal(r.calls.length, 1, r.out);
  assert.deepEqual(r.calls[0].args.slice(3, 7), ['--spawn', 'same-dir', '--capacity', '1']);
  assert.match(r.out, /its reattach to session_x ran and ended/);
  // the other direction: a restart whose session never came up is held for the hour, as a start is
  const q = project({ roles: [{ id: 'builder', host: 'pc' }] });
  register(q, 'builder', { remote_session_id: 'session_x' });
  R.record(q.root, { type: 'restart', at: at(0), instance: 'builder', pid: 901, session_id: 'session_x', from: '0.1.0', to: '0.2.0', stopped: 900 });
  const held = run(q, ['start'], { now: at(15) });
  assert.equal(held.calls.length, 0);
  assert.match(held.out, /held: started 2026-11-04 09:00 UTC/);
});

test('a role session already open, or whose started server still runs, is not started', () => {
  const p = project();
  const open = [{ cwd: p.dir('chief-of-staff') }, { cwd: `${p.dir('builder')}/` }];
  const r = run(p, ['start'], { live: open });
  assert.equal(r.calls.length, 0);
  assert.match(r.out, /All 2 role sessions of ex on pc are running\./);
  // the builder's server started an hour and a half ago, still alive, its session not listed yet
  R.record(p.root, { type: 'start', at: iso(Date.parse(T0) - 1.5 * H), instance: 'builder', pid: 777, args: [] });
  const s = run(p, ['start'], { live: [open[0]], alive: (pid) => pid === 777 });
  assert.equal(s.calls.length, 0);
  assert.match(s.out, /All 2 role sessions of ex on pc are running\./);
  assert.match(JSON.parse(run(p, ['check', '--json'], { live: [open[0]], alive: (pid) => pid === 777 }).out).instances[1].running, /Remote Control server started .* \(pid 777\) still runs/);
  // the same server gone: started
  const g = run(p, ['start'], { live: [open[0]], alive: () => false });
  assert.equal(g.calls.length, 1);
});

test('no work in flight: nothing is started and the check says so; each kind of work in flight starts the team', () => {
  const p = project();
  const none = run(p, ['start'], { beads: [{ id: 'ex-2', status: 'open' }], prs: [{ number: 9, headRefName: 'feature/x' }] });
  assert.equal(none.calls.length, 0);
  assert.match(none.out, /No work in flight \(no bead in progress, no open pull request from a team branch, no message or handoff waiting\): no role session is started\./);
  assert.match(none.out, /Missing: chief-of-staff .*not started now \(no work in flight\)/);
  const pr = run(project(), ['start'], { beads: [], prs: [{ number: 12, headRefName: 'team/builder' }] });
  assert.equal(pr.calls.length, 2);
  assert.match(pr.out, /pull request #12 open from team\/builder/);
  const q = project();
  require('./lib/inbox.js').queue(q.root, { to: 'builder', from: 'chief-of-staff', message: 'review is back' });
  const msg = run(q, ['start'], { beads: [] });
  assert.equal(msg.calls.length, 2);
  assert.match(msg.out, /1 message waiting for builder/);
  const h = project();
  require('./lib/handoff.js').queue(h.root, { bead: 'ex-3', step: 'deploy', to: 'delivery-lead', pr: 3 });
  assert.equal(run(h, ['start'], { beads: [] }).calls.length, 2);
});

test('the cap holds: one start per instance an hour, six a day', () => {
  const p = project({ roles: [{ id: 'builder', host: 'pc' }] });
  assert.equal(run(p, ['start']).calls.length, 1);
  const soon = run(p, ['start'], { now: iso(Date.parse(T0) + 59 * 60e3) });
  assert.equal(soon.calls.length, 0);
  assert.match(soon.out, /held: started 2026-11-04 09:00 UTC; the next start is after 2026-11-04 10:00 UTC/);
  let t = Date.parse(T0);
  for (let i = 0; i < 5; i++) { t += H; assert.equal(run(p, ['start'], { now: iso(t) }).calls.length, 1, `start ${i + 2}`); }
  t += H;
  const seventh = run(p, ['start'], { now: iso(t) });
  assert.equal(seventh.calls.length, 0);
  assert.match(seventh.out, /started 6 times in the last day/);
  assert.equal(run(p, ['start'], { now: iso(Date.parse(T0) + 24 * H + 60e3) }).calls.length, 1, 'a day after the first start, one more');
});

test('an unreadable source is said, never "all running"; an unknown session list starts nothing', () => {
  const p = project();
  const bd = run(p, ['check'], { bd: failing, live: [{ cwd: p.dir('chief-of-staff') }, { cwd: p.dir('builder') }], prs: { unreadable: 'gh is signed out' } });
  assert.match(bd.out, /Unreadable: beads in progress \(bd list: database unreachable\)\./);
  assert.match(bd.out, /Unreadable: open pull requests \(gh is signed out\)\./);
  assert.doesNotMatch(bd.out, /All \d+ role sessions/);
  assert.match(bd.out, /Running: chief-of-staff, builder/);
  // what was read still counts: a message waiting starts the team although bd could not be read
  require('./lib/inbox.js').queue(p.root, { to: 'builder', from: 'chief-of-staff', message: 'x' });
  assert.equal(run(p, ['start'], { bd: failing }).calls.length, 2);
  const q = project();
  const blind = run(q, ['start'], { live: null });
  assert.equal(blind.calls.length, 0);
  assert.match(blind.out, /Unreadable: the open sessions \(`claude agents --json` failed\)/);
  assert.match(blind.out, /Not known whether running: chief-of-staff, builder/);
  assert.doesNotMatch(blind.out, /All \d+ role sessions/);
  assert.equal(JSON.parse(run(q, ['check', '--json'], { live: null }).out).go, false, 'the facts say no start either');
});

test('the owner\'s pause, or a pause that cannot be read, starts nothing; no pause starts the team', () => {
  const paused = run(project(), ['start'], { pause: () => ({ paused: true }) });
  assert.equal(paused.calls.length, 0);
  assert.match(paused.out, /Paused by the owner: no role session is started or woken\./);
  const unknown = run(project(), ['start'], { pause: () => { throw new Error('goal sheet damaged'); } });
  assert.equal(unknown.calls.length, 0);
  assert.match(unknown.out, /Unreadable: the owner's pause \(goal sheet damaged\)\./);
  assert.equal(run(project(), ['start'], { pause: () => ({ paused: false }) }).calls.length, 2);
});

test('a team mode Remote Control does not take starts nothing, with the reason; default and manual send no mode flag (claude\'s own default)', () => {
  const m = run(project({ mode: 'bogus' }), ['start']);
  assert.equal(m.calls.length, 0);
  assert.match(m.out, /not started: team.json permission_mode "bogus" is not one Remote Control takes/);
  for (const mode of ['default', 'manual']) {
    const d = run(project({ mode }), ['start']);
    assert.equal(d.calls.length, 2, `${mode}: ${d.out}`);
    for (const c of d.calls) assert.ok(!c.args.includes('--permission-mode'), `${mode}: ${c.args.join(' ')}`);
  }
});

test('start is refused in a builder\'s role session and allowed in the Chief of Staff\'s and outside any role; check runs in any', () => {
  const p = project();
  const builder = { DELIVERY_ROLE: 'builder', DELIVERY_ROLE_ID: 'builder', DELIVERY_ROLE_DIR: p.dir('builder') };
  const refused = run(p, ['start'], { env: builder, who: { root: p.root, team: p.team, roleId: 'builder' } });
  assert.equal(refused.code, 1);
  assert.match(refused.out, /start is the Chief of Staff's, the host manager's and the host job's .*role builder/);
  assert.equal(refused.calls.length, 0);
  assert.equal(run(p, ['check'], { env: builder, who: { root: p.root, team: p.team, roleId: 'builder' } }).code, 0);
  // the marker says builder: a chief-of-staff variable does not make it the chief
  assert.equal(run(p, ['start'], { env: { ...builder, DELIVERY_ROLE_ID: 'chief-of-staff' }, who: { root: p.root, team: p.team, roleId: 'builder' } }).code, 1);
  const chief = run(p, ['start'], { env: { DELIVERY_ROLE: 'chief-of-staff', DELIVERY_ROLE_ID: 'chief-of-staff' }, who: { root: p.root, team: p.team, roleId: 'chief-of-staff' } });
  assert.equal(chief.code, 0, chief.out);
  assert.equal(chief.calls.length, 2);
  const job = run(project(), ['start']);
  assert.equal(job.code, 0);
  assert.equal(job.calls.length, 2);
});

test('--dry-run says what it would start and starts nothing; --json gives the facts', () => {
  const p = project();
  const d = run(p, ['start', '--dry-run']);
  assert.equal(d.calls.length, 0);
  assert.match(d.out, /Missing: builder .*would start: claude remote-control --name builder@ex --spawn same-dir --capacity 1 --permission-mode auto/);
  assert.equal(R.ledger(p.root).length, 0);
  const j = JSON.parse(run(p, ['check', '--json']).out);
  assert.equal(j.go, true);
  assert.deepEqual(j.missing.map((i) => i.instance), ['chief-of-staff', 'builder']);
  assert.equal(run(p, ['wake']).code, 2);
});

test('a Remote Control session records its link in the roster at its start; any other session keeps the last one', () => {
  const config = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-config-'));
  const roleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-role-'));
  fs.mkdirSync(path.join(config, 'sessions'));
  fs.writeFileSync(path.join(config, 'sessions', '123.json'), JSON.stringify({ pid: 123, sessionId: 'uuid-1', cwd: roleDir, bridgeSessionId: 'session_own' }));
  assert.equal(R.remoteSessionOf({ env: { CLAUDE_CODE_ENVIRONMENT_KIND: 'bridge' }, sessionId: 'uuid-1', roleDir, configDir: config }), 'session_own');
  assert.equal(R.remoteSessionOf({ env: {}, sessionId: 'uuid-1', roleDir, configDir: config }), null, 'not under Remote Control');
  const d = path.join(config, 'projects', R.projectKey(roleDir));
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'bridge-pointer.json'), JSON.stringify({ sessionId: 'session_pointer', pid: 5 }));
  assert.equal(R.remoteSessionOf({ env: { CLAUDE_CODE_ENVIRONMENT_KIND: 'bridge' }, sessionId: 'uuid-2', roleDir, configDir: config }), 'session_pointer', 'its own file not written yet: the pointer');
  assert.equal(R.projectKey('/srv/w/ex-team/chief-of-staff'), '-srv-w-ex-team-chief-of-staff');
  const p = project();
  register(p, 'builder', { remote_session_id: 'session_a' });
  register(p, 'builder', { session_id: 'sess-2' });
  assert.equal(RO.readRoster(p.root).instances.builder.remote_session_id, 'session_a');
  register(p, 'builder', { remote_session_id: 'session_b' });
  assert.equal(RO.readRoster(p.root).instances.builder.remote_session_id, 'session_b');
});

test('the role-context hook passes a Remote Control session\'s link to the roster at its start', () => {
  const { prepareRole } = require('./prepare-role.js');
  const { sessionStartText } = require('../hooks/scripts/role-context.js');
  // a project repository with the test manifest, as role-context.test.js makes it (prepare-role clones it)
  const { execFileSync } = require('child_process');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'rc-project-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: repo });
  git('init', '-q');
  fs.mkdirSync(path.join(repo, '.delivery', 'team'), { recursive: true });
  for (const f of ['team.json', 'hosts.json']) fs.copyFileSync(path.join(__dirname, 'testing', 'manifest', f), path.join(repo, '.delivery', 'team', f));
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  const root = repo;
  const { roleDir } = prepareRole({ projectRoot: root, instance: 'staffing', teamDir: fs.mkdtempSync(path.join(os.tmpdir(), 'rc-team-')), pluginRoot: path.join(__dirname, '..'), user: 'tester' });
  const prev = process.env.DELIVERY_ROLE;
  process.env.DELIVERY_ROLE = 'staffing';
  try {
    sessionStartText({ cwd: roleDir, session_id: 'sess-rc' }, path.join(__dirname, '..'), { now: T0, claim: () => null, remoteSession: ({ sessionId, roleDir: d }) => (sessionId === 'sess-rc' && d === roleDir ? 'session_hook' : null) });
    assert.equal(RO.readRoster(root).instances.staffing.remote_session_id, 'session_hook');
    sessionStartText({ cwd: roleDir, session_id: 'sess-plain' }, path.join(__dirname, '..'), { now: T0, claim: () => null, remoteSession: () => null });
    assert.equal(RO.readRoster(root).instances.staffing.remote_session_id, 'session_hook', 'kept by a session not under Remote Control');
  } finally { if (prev === undefined) delete process.env.DELIVERY_ROLE; else process.env.DELIVERY_ROLE = prev; }
});

test('in a role session the script itself refuses start to a role that does not start sessions; check still runs', () => {
  const { harness } = require('./testing/role-harness.js');
  const h = harness();
  const cmd = (sub) => `${h.script('team-revive.js')} ${sub}`;
  for (const inst of ['product-manager', 'builder-1']) {
    const r = h.bash(inst, cmd('start'));
    assert.equal(r.code, 1, r.deny || r.out);
    assert.match(r.out, /start is the Chief of Staff's, the host manager's and the host job's/, inst);
  }
  const check = h.bash('builder-1', cmd('check'));
  assert.equal(check.code, 0, check.deny || check.out);
});

test('the watchdog\'s host-job run starts the missing role sessions after its wakes; check does not', () => {
  const p = project();
  const seen = [];
  const revive = (root, o) => { seen.push({ root, ...o }); return ['Started: builder (pid 1): x.']; };
  const env = { ...process.env, DELIVERY_ROLE: '', DELIVERY_ROLE_ID: '', DELIVERY_ROLE_DIR: '' };
  const deps = { cwd: p.root, env, now: T0, live: [], bd: store(BUSY), spawn: () => 1, sweep: () => ({ removed: [], failed: [] }), revive };
  const r = watchdog.main(['run', '--project', p.root], deps);
  assert.equal(seen.length, 1, r.out);
  assert.equal(seen[0].root, p.root);
  assert.equal(seen[0].dryRun, false);
  assert.match(r.out, /Team: Started: builder \(pid 1\): x\./);
  watchdog.main(['check', '--project', p.root], deps);
  assert.equal(seen.length, 1, 'check starts nothing');
  // the default in the sealed test runner starts nothing, whatever the record says
  assert.equal(watchdog.main(['run', '--project', p.root], { ...deps, revive: undefined, env: { ...env, DELIVERY_SEALED_RUN: '1' } }).code, 0);
});

// the facts a start reads, injected, for revive() called directly (as the watchdog's host job does)
const reviveDeps = (p, spawn) => ({ start: true, cwd: p.root, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live: [], prs: [], alive: () => false, configDir: p.config, spawn });
const lockFile = (p) => path.join(p.root, '.delivery', 'watchdog', 'revive.lock');

test('two start passes at once (the Chief of Staff\'s and the host job\'s) open one link per instance: the second finds the start lock held', () => {
  const p = project();
  const calls = [];
  let inner = null;
  let entered = false;
  const spawn = (bin, args, opts) => {
    calls.push(opts.cwd);
    // a second pass starts while the first is spawning, before it recorded anything
    if (!entered) { entered = true; inner = TR.revive(p.root, p.team, reviveDeps(p, spawn)); }
    return 4000 + calls.length;
  };
  const outer = TR.revive(p.root, p.team, reviveDeps(p, spawn));
  assert.deepEqual(calls, [p.dir('chief-of-staff'), p.dir('builder')], 'one spawn per instance');
  assert.deepEqual(inner.started, {});
  assert.match(inner.lines.join('\n'), new RegExp(`another start pass holds the start lock \\(pid ${process.pid}\\b`));
  assert.deepEqual(Object.keys(outer.started), ['chief-of-staff', 'builder']);
  assert.equal(fs.existsSync(lockFile(p)), false, 'the lock is released after the pass');
  // check and --dry-run never take the lock
  fs.mkdirSync(path.dirname(lockFile(p)), { recursive: true });
  fs.writeFileSync(lockFile(p), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  assert.equal(run(p, ['check']).code, 0);
  assert.match(run(p, ['start', '--dry-run'], { now: iso(Date.parse(T0) + 2 * H) }).out, /would start/);
});

test('a fresh start lock held by a live pass starts nothing; a stale lock (old, or its pid gone) is broken', () => {
  const p = project();
  fs.mkdirSync(path.dirname(lockFile(p)), { recursive: true });
  fs.writeFileSync(lockFile(p), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  const held = run(p, ['start']);
  assert.equal(held.calls.length, 0);
  assert.match(held.out, new RegExp(`another start pass holds the start lock \\(pid ${process.pid}\\b`));
  assert.ok(fs.existsSync(lockFile(p)), 'a lock that is not ours is left in place');
  // the same lock, older than the stale limit: broken, and the start runs
  const old = (Date.now() - 10 * 60e3) / 1000;
  fs.utimesSync(lockFile(p), old, old);
  assert.equal(run(p, ['start']).calls.length, 2);
  // a fresh lock whose pid no longer runs: broken
  const q = project();
  fs.mkdirSync(path.dirname(lockFile(q)), { recursive: true });
  fs.writeFileSync(lockFile(q), JSON.stringify({ pid: 2 ** 30, at: new Date().toISOString() }));
  assert.equal(run(q, ['start']).calls.length, 2);
  assert.equal(fs.existsSync(lockFile(q)), false);
});

test('a process list that cannot be read is not a running server: the instance is not started, and the check says why', () => {
  // serverAlive: ps failing is unknown (null), never running
  const kill = () => true;
  assert.equal(TR.serverAlive(4242, { kill, exec: () => { throw new Error('ps: timed out'); } }), null);
  assert.equal(TR.serverAlive(4242, { kill, exec: () => '/usr/bin/vim notes.txt\n' }), false);
  assert.equal(TR.serverAlive(4242, { kill, exec: () => 'claude remote-control --name builder@ex\n' }), true);
  assert.equal(TR.serverAlive(4242, { kill: () => { const e = new Error('no such process'); e.code = 'ESRCH'; throw e; }, exec: () => 'claude remote-control' }), false);
  // its last started server's liveness unknown: not running, not started, named
  const p = project({ roles: [{ id: 'builder', host: 'pc' }] });
  R.record(p.root, { type: 'start', at: iso(Date.parse(T0) - 2 * H), instance: 'builder', pid: 777, args: [] });
  const r = run(p, ['start'], { alive: () => null });
  assert.equal(r.calls.length, 0, r.out);
  assert.match(r.out, /Missing: builder .*held: the process list could not be read, so whether its Remote Control server started .* \(pid 777\) still runs is not known/);
  assert.doesNotMatch(r.out, /All \d+ role sessions/);
  const j = JSON.parse(run(p, ['check', '--json'], { alive: () => null }).out).instances[0];
  assert.equal(j.running, null);
});

// `claude remote-control --help` on claude 2.1.318 (devbox, 2026-11-07), the flags team-revive uses, verbatim
const RC_HELP_2_1_318 = `
  --session-id <id>                Reattach to a specific session by ID (cannot be
                                   used with spawn flags or --continue)
  --permission-mode <mode>         Permission mode for spawned sessions
                                   (acceptEdits, auto, bypassPermissions, default, dontAsk, plan)
  --spawn <mode>                   Spawn mode: same-dir, worktree, session
                                   (default: same-dir)
  --name <name>                    Name for the session (shown in claude.ai/code)
  --capacity <N>                   Max concurrent sessions in worktree or
                                   same-dir mode (default: 32)
`;
// what the same claude's parser said to `--permission-mode bogus` (it says "manual" where the help says "default")
const RC_PARSER_MODES = 'Error: Invalid permission mode \'bogus\'. Valid modes: acceptEdits, auto, bypassPermissions, manual, dontAsk, plan';
// and to `--session-id x --spawn session`: the flags a reattach never takes
const RC_SESSION_ID_EXCLUDES = ['--spawn', '--capacity', '--create-session-in-dir', '--continue'];

function helpFacts(text) {
  const flat = text.replace(/\s+/g, ' ');
  const flags = new Set((text.match(/(?:^|\s)(--[a-z][a-z-]*)/g) || []).map((x) => x.trim()));
  const spawn = (flat.match(/--spawn <[^>]*> Spawn mode: ([a-z-]+(?:, [a-z-]+)*)/) || [])[1];
  const modes = (flat.match(/--permission-mode <[^>]*> Permission mode for spawned sessions \(([^)]*)\)/) || [])[1];
  return { flags, spawn: spawn ? spawn.split(', ') : [], modes: modes ? modes.split(/,\s*/) : [] };
}
// the argv a start builds, for every mode team.json may hold, with a reattach id and without
function builtArgs() {
  const out = [];
  for (const mode of [undefined, 'default', 'manual', ...R.RC_MODES]) {
    for (const remote of [null, 'session_abc']) {
      const p = project({ mode, roles: [{ id: 'builder', host: 'pc' }] });
      if (remote) register(p, 'builder', { remote_session_id: remote });
      const it = JSON.parse(run(p, ['check', '--json']).out).instances[0];
      assert.ok(!it.skip, `${mode}: ${it.skip}`);
      out.push({ mode, remote, args: it.args });
    }
  }
  return out;
}
function assertArgsMatchHelp(text) {
  const h = helpFacts(text);
  const parser = RC_PARSER_MODES.split('Valid modes: ')[1].split(/,\s*/);
  assert.ok(h.spawn.length && h.modes.length, 'the help names the spawn modes and the permission modes');
  for (const { mode, remote, args } of builtArgs()) {
    const at = `${mode || 'no mode'}${remote ? ', reattach' : ''}: ${args.join(' ')}`;
    assert.equal(args[0], 'remote-control', at);
    const used = args.filter((a) => a.startsWith('--'));
    for (const f of used) assert.ok(h.flags.has(f), `${f} is not in the help (${at})`);
    const val = (f) => args[args.indexOf(f) + 1];
    if (used.includes('--spawn')) assert.ok(h.spawn.includes(val('--spawn')), `--spawn ${val('--spawn')} (${at})`);
    if (used.includes('--permission-mode')) {
      assert.ok(h.modes.includes(val('--permission-mode')), `--permission-mode ${val('--permission-mode')} is not in the help (${at})`);
      assert.ok(parser.includes(val('--permission-mode')), `--permission-mode ${val('--permission-mode')} is refused by the parser (${at})`);
    }
    if (used.includes('--session-id')) for (const f of RC_SESSION_ID_EXCLUDES) assert.ok(!used.includes(f), `--session-id with ${f} (${at})`);
    assert.equal(used.includes('--session-id'), Boolean(remote), at);
  }
}

test('the argv a start builds is one claude remote-control 2.1.318 takes: flags in its help, --spawn and --permission-mode values it lists, --session-id never with spawn flags', () => {
  assertArgsMatchHelp(RC_HELP_2_1_318);
});

// never `claude remote-control` without --help: that starts a server
test('the argv matches the live `claude remote-control --help` on this host (DELIVERY_CLAUDE_HELP_LIVE=1 only)', (t) => {
  if (process.env.DELIVERY_CLAUDE_HELP_LIVE !== '1') { t.skip('set DELIVERY_CLAUDE_HELP_LIVE=1 to read the host claude'); return; }
  const r = require('child_process').spawnSync('claude', ['remote-control', '--help'], { encoding: 'utf8', timeout: 30000 });
  if (r.error && r.error.code === 'ENOENT') { t.skip('claude is not on PATH'); return; }
  assert.equal(r.status, 0, String(r.stderr || r.error || ''));
  assertArgsMatchHelp(`${r.stdout}\n${r.stderr}`);
});

test('the host manager runs start like the Chief of Staff; --project names any team; a host-manager instance is never started here', () => {
  const p = project({ roles: [{ id: 'chief-of-staff', host: 'pc' }, { id: 'builder', host: 'pc' }, { id: 'host-manager', host: 'pc' }] });
  const hm = run(p, ['start'], { env: { DELIVERY_ROLE: 'host-manager', DELIVERY_ROLE_ID: 'host-manager' }, who: { root: p.root, team: p.team, roleId: 'host-manager' } });
  assert.equal(hm.code, 0, hm.out);
  assert.deepEqual(hm.calls.map((c) => c.cwd).sort(), [p.dir('builder'), p.dir('chief-of-staff')].sort(), 'its own unit keeps the host manager: no second server in its directory');
  assert.doesNotMatch(hm.out, /host-manager/);
  // --project: from another team's directory, the named team is the one read
  const q = project();
  fs.writeFileSync(path.join(q.root, '.delivery', 'team', 'hosts.json'), JSON.stringify({ hosts: { pc: {} } }));
  const r = TR.main(['check', '--json', '--project', q.root], { cwd: p.root, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live: [], prs: [], alive: () => false, configDir: q.config });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(JSON.parse(r.out).missing.map((i) => i.roleDir), [q.dir('chief-of-staff'), q.dir('builder')]);
});

test('only: a start pass brings back the named instances and leaves the rest down', () => {
  const p = project();
  const s = spawner();
  const r = TR.revive(p.root, p.team, { start: true, cwd: p.root, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live: [], prs: [], alive: () => false, configDir: p.config, spawn: s.fn, only: ['builder'] });
  assert.deepEqual(s.calls.map((c) => c.cwd), [p.dir('builder')]);
  assert.deepEqual(Object.keys(r.started), ['builder']);
});

// ---- a role session still open on an older plugin than the installed one (delivery-plugin-planning-hjx.1.6.7) ----
// The chief-of-staff session on a real host ran 0.43.55 hooks three days after 0.43.74 was installed: Claude
// Code loads a plugin's hooks at a session's start, so only a restart moves its lane onto the new version.
const COS_DIR = (p) => p.dir('chief-of-staff');
const bridgeFile = (p, { pid = 5100, sessionId = 'sess-chief-of-staff', cwd, bridgeSessionId = 'session_cos' } = {}) => {
  fs.mkdirSync(path.join(p.config, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(p.config, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId, cwd, bridgeSessionId }));
};
// the chief on 0.43.55, open and idle under a Remote Control server (pid 5000); builder open and current
function staleTeam({ version = '0.43.55', status = 'idle', rosterSession = 'sess-chief-of-staff' } = {}) {
  const p = project();
  register(p, 'chief-of-staff', { plugin_version: version, session_id: rosterSession });
  register(p, 'builder', { plugin_version: '0.43.74' });
  bridgeFile(p, { cwd: COS_DIR(p) });
  const live = [
    { cwd: COS_DIR(p), sessionId: 'sess-chief-of-staff', pid: 5100, name: 'Chief of Staff', status },
    { cwd: p.dir('builder'), sessionId: 'sess-builder', pid: 5200, name: 'builder@ex', status: 'idle' },
  ];
  return { p, live };
}
// a restart does not rewrite the roster's plugin_version (only team-join.js register does), so a session
// restarted on the installed plugin kept reading as older and was restarted again each pass
test('a session whose process started after the installed version was installed for it is not stale, whatever its roster records', () => {
  const { p, live } = staleTeam();
  const r = restartRun(p, ['start'], { live, installed: '0.43.74' });
  assert.equal(r.stops.length, 1, 'without the evidence it is restarted');
  const q = staleTeam();
  const again = TR.main(['check'], { cwd: q.p.root, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live: q.live, prs: [], alive: () => false, configDir: q.p.config, installed: '0.43.74', server: RC_OF_CHIEF, loaded: (dir, pid) => dir === COS_DIR(q.p) && pid === 5100, who: { root: q.p.root, team: q.p.team, roleId: null } });
  assert.doesNotMatch(again.out, /Stale: chief-of-staff/, again.out);
  assert.match(again.out, /All 2 role sessions of ex on pc are running/, again.out);
});

test('loadedInstalled: true only when the process began after the install of the installed version that serves its directory', () => {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'li-'));
  fs.mkdirSync(path.join(cfg, 'plugins'));
  const write = (...rows) => fs.writeFileSync(path.join(cfg, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'delivery@ai-augmentation-systems': rows } }));
  const past = '2000-01-01T00:00:00.000Z';
  const future = '2999-01-01T00:00:00.000Z';
  const dir = '/some/role';
  write({ scope: 'user', version: '1.2.3', lastUpdated: past });
  assert.equal(TR.loadedInstalled(cfg, '1.2.3', dir, process.pid), true, 'started after the install');
  assert.equal(TR.loadedInstalled(cfg, '1.2.4', dir, process.pid), false, 'a different version is installed');
  write({ scope: 'user', version: '1.2.3', lastUpdated: future });
  assert.equal(TR.loadedInstalled(cfg, '1.2.3', dir, process.pid), false, 'installed after the process began');
  write({ scope: 'user', version: '1.2.3', lastUpdated: past }, { scope: 'local', projectPath: dir, version: '1.2.2', lastUpdated: past });
  assert.equal(TR.loadedInstalled(cfg, '1.2.3', dir, process.pid), false, 'its own local install is older');
  assert.equal(TR.loadedInstalled(cfg, '1.2.3', '/other', process.pid), true, 'another directory uses the user install');
  assert.equal(TR.loadedInstalled(cfg, '1.2.3', dir, 0), false, 'no process');
  assert.equal(TR.loadedInstalled(path.join(cfg, 'none'), '1.2.3', dir, process.pid), false, 'no record');
  fs.rmSync(cfg, { recursive: true, force: true });
});

const RC_OF_CHIEF = (pid) => (pid === 5100 ? { pid: 5000, self: false } : null);
function restartRun(p, argv, { live, server = RC_OF_CHIEF, stop = () => true, relist, pause, installed = '0.43.74', spawnThrows, dir = fakeDirectory() } = {}) {
  const spawn = spawner();
  if (spawnThrows) spawn.fn = () => { throw new Error(spawnThrows); };
  const stops = [];
  const r = TR.main(argv, { cwd: p.root, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live, prs: [], alive: () => false, configDir: p.config, spawn: spawn.fn, installed, server, stop: (s, c) => { stops.push([s, c]); return stop(s, c); }, relist, pause, sdFetch: dir.fetch, who: { root: p.root, team: p.team, roleId: null } });
  return { ...r, calls: spawn.calls, stops };
}

test('an idle role session on an older plugin is restarted on the installed one: its Remote Control server stops, and a new one reattaches the same link', () => {
  const { p, live } = staleTeam();
  const r = restartRun(p, ['start'], { live });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.stops, [[5000, 5100]], 'the server of the chief session is stopped, nothing else');
  assert.equal(r.calls.length, 1, r.out);
  assert.deepEqual(r.calls[0].args, ['remote-control', '--name', 'chief-of-staff@ex', '--session-id', 'session_cos', '--permission-mode', 'auto']);
  assert.equal(r.calls[0].cwd, COS_DIR(p));
  assert.equal(r.calls[0].env.DELIVERY_ROLE, 'chief-of-staff');
  const row = R.ledger(p.root).find((x) => x.type === 'restart');
  assert.ok(row, 'the restart is a ledger row');
  assert.equal(row.instance, 'chief-of-staff');
  assert.equal(row.from, '0.43.55');
  assert.equal(row.to, '0.43.74');
  assert.equal(row.stopped, 5000);
  assert.equal(row.session_id, 'session_cos');
  assert.match(r.out, /Restarted: chief-of-staff on 0\.43\.74 \(pid 4001\)/);
  assert.doesNotMatch(r.out, /Stale: builder/, 'a session on the installed version is left alone');
});

test('a held project\'s running session is not restarted: a team.json that newly sets bypassPermissions, or a project the last upgrade held back', () => {
  const { p, live } = staleTeam();
  const f = path.join(p.root, '.delivery', 'team', 'team.json');
  const was = fs.readFileSync(f, 'utf8');
  fs.writeFileSync(path.join(COS_DIR(p), '.delivery-role.json'), JSON.stringify({ instance: 'chief-of-staff', project_root: p.root }));
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(was), permission_mode: 'bypassPermissions' }));
  p.team.permission_mode = 'bypassPermissions';
  const r = restartRun(p, ['start'], { live });
  assert.deepEqual([r.stops, r.calls], [[], []], r.out);
  assert.match(r.out, /Stale: chief-of-staff .*; held: .*newly sets permission_mode bypassPermissions/);
  fs.writeFileSync(f, was);
  delete p.team.permission_mode;
  const spawn = spawner();
  const go = (heldBack) => TR.revive(p.root, p.team, { ...reviveDeps(p, spawn.fn), live, relist: () => live, installed: '0.43.74', server: RC_OF_CHIEF, stop: () => true, sdFetch: fakeDirectory().fetch, heldBack }).lines.join('\n');
  assert.match(go('the last upgrade held it'), /Stale: chief-of-staff .*; held: the last upgrade held it/);
  assert.equal(spawn.calls.length, 0);
  assert.match(go(null), /Restarted: chief-of-staff/);
});

test('check and start --dry-run name the stale session and stop nothing', () => {
  for (const argv of [['check'], ['start', '--dry-run']]) {
    const { p, live } = staleTeam();
    const r = restartRun(p, argv, { live });
    assert.equal(r.stops.length, 0, argv.join(' '));
    assert.equal(r.calls.length, 0, argv.join(' '));
    assert.match(r.out, /Stale: chief-of-staff runs the delivery plugin 0\.43\.55 and 0\.43\.74 is installed; (restart runs|would restart): stop its Remote Control server \(pid 5000\)/, argv.join(' '));
    assert.equal(R.ledger(p.root).length, 0);
  }
});

test('a session on the installed version, a newer one, or with no version known is not restarted', () => {
  for (const version of ['0.43.74', '0.43.80', null]) {
    const { p, live } = staleTeam({ version });
    const r = restartRun(p, ['start'], { live });
    assert.equal(r.stops.length, 0, String(version));
    assert.doesNotMatch(r.out, /Stale:/, String(version));
  }
});

test('the roster version of another session says nothing about the one open now: not restarted', () => {
  const { p, live } = staleTeam({ rosterSession: 'sess-older' });
  const r = restartRun(p, ['start'], { live });
  assert.equal(r.stops.length, 0);
  assert.doesNotMatch(r.out, /Stale:/);
});

test('a stale session that is working is held until it is idle between turns, read twice', () => {
  const { p, live } = staleTeam({ status: 'busy' });
  const r = restartRun(p, ['start'], { live });
  assert.equal(r.stops.length, 0);
  assert.match(r.out, /Stale: chief-of-staff .*held: it is busy; it is restarted only when idle between turns/);
  // idle at the first read, busy at the read just before the stop
  const t2 = staleTeam();
  const r2 = restartRun(t2.p, ['start'], { live: t2.live, relist: () => t2.live.map((s) => ({ ...s, status: 'busy' })) });
  assert.equal(r2.stops.length, 0);
  assert.equal(r2.calls.length, 0);
  assert.match(r2.out, /not restarted: it became busy just before the stop/);
});

test('a stale session not under a Remote Control server, or one this pass runs inside, is not stopped', () => {
  const a = staleTeam();
  const r = restartRun(a.p, ['start'], { live: a.live, server: () => null });
  assert.equal(r.stops.length, 0);
  assert.match(r.out, /not restarted: it does not run under a Remote Control server/);
  const b = staleTeam();
  const r2 = restartRun(b.p, ['start'], { live: b.live, server: () => ({ pid: 5000, self: true }) });
  assert.equal(r2.stops.length, 0);
  assert.match(r2.out, /not restarted: this pass runs inside it/);
  const c = staleTeam();
  const r3 = restartRun(c.p, ['start'], { live: c.live, server: () => ({ unreadable: 'ps failed' }) });
  assert.equal(r3.stops.length, 0);
  assert.match(r3.out, /held: the process list could not be read/);
});

test('a stale session with no Remote Control id recorded is not stopped: the owner would get a new link', () => {
  const { p, live } = staleTeam();
  fs.rmSync(path.join(p.config, 'sessions'), { recursive: true });
  const r = restartRun(p, ['start'], { live });
  assert.equal(r.stops.length, 0);
  assert.match(r.out, /not restarted: no Remote Control session id is recorded for it/);
});

test('a server that does not stop is never doubled: no start, a restart-failed row', () => {
  const { p, live } = staleTeam();
  const r = restartRun(p, ['start'], { live, stop: () => false });
  assert.equal(r.calls.length, 0);
  assert.match(r.out, /not restarted: its Remote Control server \(pid 5000\) did not stop/);
  assert.equal(R.ledger(p.root)[0].type, 'restart-failed');
});

test('a restart whose new server does not start leaves a restart-failed row, and the hourly cap counts it', () => {
  const { p, live } = staleTeam();
  const r = restartRun(p, ['start'], { live, spawnThrows: 'spawn EAGAIN' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /its Remote Control server stopped, and the new one did not start: spawn EAGAIN/);
  const row = R.ledger(p.root).find((x) => x.type === 'restart-failed');
  assert.ok(row, r.out);
  assert.equal(row.stopped, 5000);
  assert.equal(row.error, 'spawn EAGAIN');
  // the result says the old session was stopped (migrate --apply reports it as changed in part)
  const fresh = staleTeam();
  const j = JSON.parse(restartRun(fresh.p, ['start', '--json'], { live: fresh.live, spawnThrows: 'spawn EAGAIN' }).out);
  assert.equal(j.restarted['chief-of-staff'].stopped, true);
  const again = restartRun(p, ['start'], { live: [] });
  assert.ok(!again.calls.some((c) => c.env.DELIVERY_ROLE === 'chief-of-staff'), again.out);
  assert.match(again.out, /chief-of-staff \(no session in [^)]*\); held: started .* \(one start an hour\)/);
});

test('the owner pause holds a restart; a restart onto a version that did not take is not tried again; the hourly cap holds', () => {
  const a = staleTeam();
  const r = restartRun(a.p, ['start'], { live: a.live, pause: () => ({ paused: true }) });
  assert.equal(r.stops.length, 0, r.out);
  assert.match(r.out, /held: the owner has paused the work; it is not served by the plugin's own unit, .*so it waits for the pause to lift/);
  // restarted two hours ago onto 0.43.74, and the session seen since still records 0.43.55
  const b = staleTeam();
  R.record(b.p.root, { type: 'restart', at: iso(Date.parse(T0) - 2 * H), instance: 'chief-of-staff', pid: 1, session_id: 'session_cos', from: '0.43.55', to: '0.43.74' });
  register(b.p, 'chief-of-staff', { plugin_version: '0.43.55', now: iso(Date.parse(T0) - H) });
  const r2 = restartRun(b.p, ['start'], { live: b.live });
  assert.equal(r2.stops.length, 0, r2.out);
  assert.match(r2.out, /held: restarted .* onto 0\.43\.74, and it still runs 0\.43\.55; not tried again/);
  // within the hour of any start, the hourly cap holds it
  const c = staleTeam();
  R.record(c.p.root, { type: 'start', at: iso(Date.parse(T0) - 10 * 60e3), instance: 'chief-of-staff', pid: 1 });
  const r3 = restartRun(c.p, ['start'], { live: c.live });
  assert.equal(r3.stops.length, 0, r3.out);
  assert.match(r3.out, /held: started .*one start an hour/);
});

test('a folder not yet prepared for the installed version: its session waits for that, and a restart made before it does not count as tried', () => {
  const mark = (p, m) => fs.writeFileSync(path.join(p.dir('chief-of-staff'), '.delivery-role.json'), JSON.stringify({ instance: 'chief-of-staff', role: 'chief-of-staff', project_root: p.root, ...m }));
  const old = { version: '0.43.55', at: iso(Date.parse(T0) - 48 * H) };
  const tried = (p) => { R.record(p.root, { type: 'restart', at: iso(Date.parse(T0) - 2 * H), instance: 'chief-of-staff', pid: 1, session_id: 'session_cos', from: '0.43.55', to: '0.43.74' }); register(p, 'chief-of-staff', { plugin_version: '0.43.55', now: iso(Date.parse(T0) - 1.5 * H) }); };
  const a = staleTeam();
  tried(a.p);
  mark(a.p, { prepared_with: '0.43.55', plugin_installs: [old] });
  const r = restartRun(a.p, ['start'], { live: a.live });
  assert.equal(r.stops.length, 0, r.out);
  assert.match(r.out, /held: its folder is prepared with 0\.43\.55, so a restart would bring that back; it is restarted once the upgrade has prepared the folder for 0\.43\.74/);
  mark(a.p, { prepared_with: '0.43.74', plugin_installs: [old, { version: '0.43.74', at: iso(Date.parse(T0) - 3 * H), prepared: iso(Date.parse(T0) - H) }] });
  const r2 = restartRun(a.p, ['start'], { live: a.live });
  assert.equal(r2.stops.length, 1, r2.out);
});

test('serverOf finds the claude remote-control parent of a session, and knows when this process runs inside it', () => {
  const ps = { 5100: '5000 /opt/claude/versions/2.1.318 --print --sdk-url https://x', 5000: '1456 /opt/claude/bin/claude remote-control --name Chief of Staff --permission-mode auto', 1456: '1 /lib/systemd/systemd --user', 7000: '6999 node watchdog.js run', 6999: '1456 bash', 8000: '5100 node team-revive.js start' };
  const exec = (pid) => { if (!ps[pid]) throw new Error('no such pid'); return `${ps[pid]}\n`; };
  assert.deepEqual(TR.serverOf(5100, { exec, self: 7000 }), { pid: 5000, self: false });
  assert.deepEqual(TR.serverOf(5100, { exec, self: 8000 }), { pid: 5000, self: true });
  // a session whose parent is a terminal shell is no Remote Control session
  ps[5300] = '6999 claude --name x';
  assert.equal(TR.serverOf(5300, { exec, self: 7000 }), null);
  assert.equal(TR.serverOf(0, { exec }), null);
  assert.ok(TR.serverOf(5100, { exec: () => { throw new Error('ps: not found'); }, self: 7000 }).unreadable);
});

test('stopServer sends SIGTERM to the server and reports whether the server and its session are gone', () => {
  const alive = new Set([5000, 5100]);
  const sent = [];
  const kill = (pid, sig) => {
    if (sig !== 0) { sent.push([pid, sig]); alive.clear(); return; }
    if (!alive.has(pid)) { const e = new Error('ESRCH'); e.code = 'ESRCH'; throw e; }
  };
  assert.equal(TR.stopServer(5000, 5100, { kill, waitMs: 50, stepMs: 10 }), true);
  assert.deepEqual(sent, [[5000, 'SIGTERM']]);
  assert.equal(TR.stopServer(5000, 5100, { kill: () => {}, waitMs: 30, stepMs: 10 }), false);
});

test('revive() itself refuses a start from a role session that may not start sessions, so code that loads it cannot skip the guard', () => {
  const p = project();
  const roleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'revive-role-'));
  fs.writeFileSync(path.join(roleDir, '.delivery-role.json'), '{}');
  const s = spawner();
  const deps = (over) => ({ ...reviveDeps(p, s.fn), ...over });
  assert.throws(() => TR.revive(p.root, p.team, deps({ cwd: roleDir, env: { DELIVERY_HOST: 'pc' } })), /start is the Chief of Staff's, the host manager's and the host job's/);
  assert.throws(() => TR.revive(p.root, p.team, deps({ cwd: p.root, env: { DELIVERY_HOST: 'pc', DELIVERY_ROLE: 'builder', DELIVERY_ROLE_ID: 'builder' } })), /role builder/);
  assert.equal(s.calls.length, 0, 'nothing started');
  // a read (check, --dry-run) is no start: it runs anywhere
  assert.equal(TR.revive(p.root, p.team, deps({ cwd: roleDir, env: { DELIVERY_HOST: 'pc' }, start: false })).started.builder, undefined);
  // the host manager and the Chief of Staff start; the host job (no role session) starts
  for (const env of [{ DELIVERY_ROLE: 'host-manager', DELIVERY_ROLE_ID: 'host-manager' }, { DELIVERY_ROLE: 'chief-of-staff', DELIVERY_ROLE_ID: 'chief-of-staff' }, {}]) {
    const q = project();
    const t = spawner();
    TR.revive(q.root, q.team, { ...reviveDeps(q, t.fn), cwd: q.root, env: { DELIVERY_HOST: 'pc', ...env } });
    assert.equal(t.calls.length, 2, JSON.stringify(env));
  }
});

// hjx.1.6.10.1: a role session started by the host job's service ran in that service's cgroup and shared
// its TasksMax with every role (eight starts aborted at once), and kept the oneshot from ending.
const startDeps = (p, extra) => ({ start: true, cwd: p.root, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live: [], prs: [], alive: () => false, configDir: p.config, systemdRun: null, ...extra });

test('each start runs in its own systemd user scope with its own limits where systemd runs, and as a plain child where it does not', () => {
  const c = R.scopedCommand('claude', ['remote-control', '--name', 'builder@ex'], { instance: 'builder-2', at: T0, systemdRun: '/usr/bin/systemd-run' });
  assert.equal(c.bin, '/usr/bin/systemd-run');
  assert.equal(c.unit, `delivery-role-builder-2-${Date.parse(T0)}`);
  assert.deepEqual(c.args, ['--user', '--scope', '--quiet', '--collect', `--unit=${c.unit}`, '-p', 'TasksMax=1000', '-p', 'MemoryMax=3G', '--', 'claude', 'remote-control', '--name', 'builder@ex']);
  assert.deepEqual(R.scopedCommand('claude', ['x'], { instance: 'builder', at: T0, systemdRun: null }), { bin: 'claude', args: ['x'], unit: null });
  // the start pass hands the scope command to spawn and records the unit
  const p = project({ roles: [{ id: 'builder', host: 'pc' }, { id: 'reality-checker', host: 'pc' }] });
  const calls = [];
  const r = TR.revive(p.root, p.team, startDeps(p, { systemdRun: '/usr/bin/systemd-run', spawn: (bin, args, opts) => { calls.push({ bin, args, cwd: opts.cwd }); return 7000 + calls.length; } }));
  assert.equal(calls.length, 2);
  for (const k of calls) { assert.equal(k.bin, '/usr/bin/systemd-run'); assert.equal(k.args[k.args.indexOf('--') + 1], 'claude'); }
  assert.notEqual(calls[0].args[4], calls[1].args[4], 'one unit per role');
  assert.match(calls[0].args[4], /^--unit=delivery-role-builder-\d+$/);
  const rows = R.ledger(p.root).filter((x) => x.type === 'start');
  assert.deepEqual(rows.map((x) => x.unit), [`delivery-role-builder-${Date.parse(T0)}`, `delivery-role-reality-checker-${Date.parse(T0)}`]);
  assert.equal(rows[0].args[0], 'remote-control', 'the ledger keeps the claude argv');
  assert.match(r.lines.join('\n'), /Started: builder \(pid 7001, scope delivery-role-builder-\d+\)/);
});

test('systemd-run is used only on Linux with a reachable user manager and systemd-run on PATH', () => {
  const rt = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-'));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'bin-'));
  fs.writeFileSync(path.join(bin, 'systemd-run'), '');
  const env = { XDG_RUNTIME_DIR: rt, PATH: `/nonexistent${path.delimiter}${bin}` };
  assert.equal(TR.systemdRunOf(env, { platform: 'linux' }), null, 'no user manager socket');
  fs.mkdirSync(path.join(rt, 'systemd'));
  fs.writeFileSync(path.join(rt, 'systemd', 'private'), '');
  assert.equal(TR.systemdRunOf(env, { platform: 'linux' }), path.join(bin, 'systemd-run'));
  assert.equal(TR.systemdRunOf(env, { platform: 'darwin' }), null);
  assert.equal(TR.systemdRunOf({ PATH: env.PATH }, { platform: 'linux' }), null, 'no XDG_RUNTIME_DIR');
  assert.equal(TR.systemdRunOf({ ...env, PATH: '/nonexistent' }, { platform: 'linux' }), null, 'no systemd-run');
});

test('a start whose process exits within a minute is recorded failed, not started, and is retried at the next pass; a start that lived is held for the hour', () => {
  const p = project({ roles: [{ id: 'builder', host: 'pc' }, { id: 'reality-checker', host: 'pc' }] });
  const spawn = (bin, args, opts) => (opts.cwd.endsWith('builder') ? 501 : 502);
  const first = TR.revive(p.root, p.team, startDeps(p, { spawn, settle: (pids) => { assert.deepEqual(pids, [501, 502]); return new Set([501]); } }));
  const out = first.lines.join('\n');
  assert.match(out, /Failed: builder \(pid 501\): its process exited within 60s of the start, so it is not counted as started/);
  assert.match(out, /Started: reality-checker \(pid 502\)/);
  const failed = R.ledger(p.root).filter((x) => x.type === 'failed');
  assert.equal(failed.length, 1);
  assert.equal(failed[0].instance, 'builder');
  assert.equal(failed[0].start_at, T0);
  const calls = [];
  const next = TR.revive(p.root, p.team, startDeps(p, { now: iso(Date.parse(T0) + 5 * 60e3), settle: () => new Set(), spawn: (bin, args, opts) => { calls.push(path.basename(opts.cwd)); return 503; } }));
  assert.deepEqual(calls, ['builder'], 'the failed start is retried five minutes later; the one that lived is held');
  assert.match(next.lines.join('\n'), /Started: builder \(pid 503\): retry after a failed start \(its start 2026-11-04 09:00 UTC \(pid 501\) exited within 60s\)/);
  assert.match(next.lines.join('\n'), /Missing: reality-checker .*held: started 2026-11-04 09:00 UTC/);
});

test('the daily cap counts failed starts: a role that crashes at every start is tried six times a day, never in a loop', () => {
  const p = project({ roles: [{ id: 'builder', host: 'pc' }] });
  let t = Date.parse(T0);
  let n = 0;
  for (let i = 0; i < 8; i++) {
    TR.revive(p.root, p.team, startDeps(p, { now: iso(t), spawn: () => { n += 1; return 600 + i; }, settle: (pids) => new Set(pids) }));
    t += 5 * 60e3;
  }
  assert.equal(n, 6);
});

test('settle waits for exits up to its limit and returns early once every start has exited; a real child that exits is seen exited', () => {
  let slept = 0;
  const gone = TR.settleStarts([11, 12], { waitMs: 10e3, stepMs: 2e3, sleep: (t) => { slept += t; }, isExited: (pid) => pid === 11 && slept >= 4e3 });
  assert.deepEqual([...gone], [11]);
  assert.equal(slept, 10e3, 'a start still running is watched for the whole wait');
  slept = 0;
  assert.deepEqual([...TR.settleStarts([11], { waitMs: 60e3, stepMs: 2e3, sleep: (t) => { slept += t; }, isExited: () => true })], [11]);
  assert.equal(slept, 0);
  const cp = require('child_process');
  const child = cp.spawn(process.execPath, ['-e', ''], { detached: true, stdio: 'ignore' });
  child.unref();
  assert.ok(TR.settleStarts([child.pid], { waitMs: 10e3, stepMs: 100 }).has(child.pid), 'an exited detached child (a zombie until reaped) counts as exited');
  const live = cp.spawn(process.execPath, ['-e', 'setTimeout(()=>{},5000)'], { detached: true, stdio: 'ignore' });
  live.unref();
  try { assert.equal(TR.exited(live.pid), false); } finally { live.kill(); }
});

// The production wiring, with nothing injected but the commands: the real spawn and its real exit
// check, and systemd-run found from the environment (rv-189 findings 1 to 3).
function fakeBin(dir, name, body) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, name);
  fs.writeFileSync(f, `#!/bin/sh\n${body}\n`);
  fs.chmodSync(f, 0o755);
  return f;
}
const realDeps = (p, env) => ({ start: true, cwd: p.root, env: { DELIVERY_HOST: 'pc', PATH: process.env.PATH, ...env }, now: T0, bd: store(BUSY), live: [], prs: [], alive: () => false, configDir: p.config });

test('with the real spawn and no settle given, a start whose process exits at once is recorded failed', () => {
  const p = project({ roles: [{ id: 'builder', host: 'pc' }] });
  const bin = fakeBin(path.join(p.root, '..', 'bin'), 'claude', 'echo crashed at start; exit 3');
  const r = TR.revive(p.root, p.team, { ...realDeps(p, { DELIVERY_CLAUDE_BIN: bin }), systemdRun: null });
  assert.match(r.lines.join('\n'), /Failed: builder \(pid \d+\): its process exited within 60s/);
  const rows = R.ledger(p.root);
  assert.deepEqual(rows.map((x) => x.type), ['start', 'failed']);
  assert.equal(rows[1].start_at, rows[0].at);
  assert.match(fs.readFileSync(path.join(p.root, rows[0].log), 'utf8'), /crashed at start/);
});

test('with systemdRun not given, systemd-run is found from the environment: a reachable user manager and systemd-run on PATH scope the start; without them it is a plain start', () => {
  const p = project({ roles: [{ id: 'builder', host: 'pc' }] });
  const rt = path.join(p.root, '..', 'run');
  fs.mkdirSync(path.join(rt, 'systemd'), { recursive: true });
  fs.writeFileSync(path.join(rt, 'systemd', 'private'), '');
  const sd = fakeBin(path.join(p.root, '..', 'sbin'), 'systemd-run', 'exit 0');
  const calls = [];
  const spawn = (bin, args) => { calls.push({ bin, args }); return 900 + calls.length; };
  const linux = process.platform === 'linux';
  TR.revive(p.root, p.team, { ...realDeps(p, { XDG_RUNTIME_DIR: rt, PATH: `${path.dirname(sd)}${path.delimiter}${process.env.PATH}` }), spawn, settle: () => new Set() });
  assert.equal(calls[0].bin, linux ? sd : 'claude', 'scoped on Linux only');
  if (linux) assert.deepEqual(calls[0].args.slice(0, 2), ['--user', '--scope']);
  const q = project({ roles: [{ id: 'builder', host: 'pc' }] });
  TR.revive(q.root, q.team, { ...realDeps(q, { PATH: `${path.dirname(sd)}${path.delimiter}${process.env.PATH}` }), spawn, settle: () => new Set() });
  assert.equal(calls[1].bin, 'claude', 'no XDG_RUNTIME_DIR: no user manager to reach, a plain start');
});

// Ninth finding of the review of 0.65.24: the same start, made by a pass that runs inside a role session's unit.
test('a start pass inside a role session\'s unit makes no plain start: with systemd-run refusing the scope, or not found, the role stays missing and the lines say why', () => {
  const FP = require('./testing/fake-procs.js');
  const inUnit = FP.inSession(os.tmpdir(), { unit: 'delivery-role-chief-of-staff-0a1b2c3d.service' });
  const WHY = /this command runs in delivery-role-chief-of-staff-0a1b2c3d\.service, the unit of a role session, and a session started from here with no scope of its own would run inside that unit/;
  // systemd-run refuses the scope: one start, its failure, and no plain start after it
  const p = project({ roles: [{ id: 'builder', host: 'pc' }] });
  const dir = path.join(p.root, '..', 'bin');
  const sd = fakeBin(dir, 'systemd-run', 'echo "Failed to start transient scope unit: Unit delivery-role-x.scope already exists." >&2; exit 1');
  const mark = path.join(dir, 'claude-ran');
  const bin = fakeBin(dir, 'claude', `echo ran > ${JSON.stringify(mark)}; exit 4`);
  const r = TR.revive(p.root, p.team, { ...realDeps(p, { DELIVERY_CLAUDE_BIN: bin }), systemdRun: sd, procs: inUnit });
  assert.deepEqual(R.ledger(p.root).map((x) => [x.type, x.held]), [['start', undefined], ['failed', undefined], ['held', 'role-unit']]);
  assert.match(r.lines.join('\n'), /Failed: builder \(pid \d+, scope delivery-role-builder-\d+\): systemd-run refused the scope, and no plain start followed: this command runs in delivery-role-chief-of-staff-0a1b2c3d\.service/);
  assert.ok(!fs.existsSync(mark), 'claude never ran');
  // no systemd-run at all: nothing is started
  const q = project({ roles: [{ id: 'builder', host: 'pc' }] });
  const bin2 = fakeBin(path.join(q.root, '..', 'bin'), 'claude', `echo ran > ${JSON.stringify(mark)}; exit 4`);
  const none = TR.revive(q.root, q.team, { ...realDeps(q, { DELIVERY_CLAUDE_BIN: bin2 }), systemdRun: null, procs: inUnit });
  assert.deepEqual(R.ledger(q.root).map((x) => [x.type, x.held]), [['held', 'role-unit']]);
  assert.match(none.lines.join('\n'), /Missing: builder \(no session in .*\); held: this command runs in delivery-role-chief-of-staff-0a1b2c3d\.service/);
  assert.match(none.lines.join('\n'), WHY);
  assert.ok(!fs.existsSync(mark), 'claude never ran');
  // the same pass from the watchdog's job starts it plain, as before
  const w = project({ roles: [{ id: 'builder', host: 'pc' }] });
  const bin3 = fakeBin(path.join(w.root, '..', 'bin'), 'claude', 'exit 4');
  TR.revive(w.root, w.team, { ...realDeps(w, { DELIVERY_CLAUDE_BIN: bin3 }), systemdRun: null, procs: FP.noSession({ unit: 'delivery-watchdog-0a1b2c3d.service' }) });
  assert.deepEqual(R.ledger(w.root).map((x) => x.type), ['start', 'failed']);
});

test('when systemd-run itself refuses the scope, the role is started again at once as a plain child, and the lines say so', () => {
  const p = project({ roles: [{ id: 'builder', host: 'pc' }] });
  const dir = path.join(p.root, '..', 'bin');
  const sd = fakeBin(dir, 'systemd-run', 'echo "Failed to start transient scope unit: Unit delivery-role-x.scope already exists." >&2; exit 1');
  const bin = fakeBin(dir, 'claude', 'exit 4');
  const r = TR.revive(p.root, p.team, { ...realDeps(p, { DELIVERY_CLAUDE_BIN: bin }), systemdRun: sd });
  const rows = R.ledger(p.root);
  assert.deepEqual(rows.map((x) => x.type), ['start', 'failed', 'start', 'failed']);
  assert.match(rows[0].unit, /^delivery-role-builder-/);
  assert.equal(rows[2].fallback_from, rows[0].unit, 'the plain start names the scope systemd-run refused');
  assert.equal(rows[2].unit, undefined);
  assert.match(r.lines.join('\n'), /Failed: builder \(pid \d+, a plain start: systemd-run refused scope delivery-role-builder-\d+\)/);
  // a claude that crashes under a scope that systemd-run did create is not started again plain
  const q = project({ roles: [{ id: 'builder', host: 'pc' }] });
  const ok = fakeBin(path.join(q.root, '..', 'bin'), 'systemd-run', 'shift 9; exec "$@"');
  TR.revive(q.root, q.team, { ...realDeps(q, { DELIVERY_CLAUDE_BIN: bin }), systemdRun: ok });
  assert.deepEqual(R.ledger(q.root).map((x) => x.type), ['start', 'failed']);
  assert.equal(TR.systemdRunRefused(path.join(q.root, 'nope.log')), false);
});

// hjx.1.6.17: one live session per role instance (lib/one-session.js), on every path that starts one
test('hjx.1.6.17: a role whose session runs inside its role directory (its worktree) is running, not missing, and is not started again', () => {
  const p = project();
  const live = [{ cwd: p.dir('chief-of-staff'), sessionId: 's-cos', name: 'chief-of-staff@ex', status: 'idle' }, { cwd: path.join(p.dir('builder'), 'product'), sessionId: 'unit-b', name: 'builder (unit)', status: 'busy' }];
  const r = run(p, ['start'], { live });
  assert.equal(r.calls.length, 0, r.out);
  assert.match(r.out, /All 2 role sessions of ex on pc are running\./);
  // a session found only by its name, elsewhere, counts too
  const q = project();
  const byName = run(q, ['start'], { live: [{ cwd: q.dir('chief-of-staff'), sessionId: 's', status: 'idle' }, { cwd: '/somewhere/else', sessionId: 'n', name: 'builder@ex', status: 'idle' }] });
  assert.equal(byName.calls.length, 0, byName.out);
});

test('hjx.1.6.17: check names a role running twice, and start adds no third session', () => {
  const p = project();
  const live = [
    { cwd: p.dir('chief-of-staff'), sessionId: 's-cos', name: 'chief-of-staff@ex', status: 'idle' },
    { cwd: p.dir('builder'), sessionId: 'b-1', name: 'builder@ex', status: 'idle' },
    { cwd: path.join(p.dir('builder'), 'product'), sessionId: 'b-2', name: 'builder-x', status: 'busy' },
  ];
  const c = run(p, ['check'], { live });
  assert.match(c.out, /^Running twice: builder: builder@ex \(idle\) in .*builder, builder-x \(busy\) in .*product\. One session per role: Staffing is told \(on a start pass\) and names the one that stays; nothing more is started for it\.$/m);
  assert.equal(run(p, ['start'], { live }).calls.length, 0);
});

test('hjx.1.6.17: a stale restart is refused when another session of the role is live, read before the stop and again just before it', () => {
  // two sessions already in the first read: no stop at all
  const { p, live } = staleTeam();
  const twice = [...live, { cwd: path.join(COS_DIR(p), 'product'), sessionId: 'cos-2', pid: 5300, name: 'cos-2', status: 'idle' }];
  const r = restartRun(p, ['start'], { live: twice });
  assert.deepEqual(r.stops, [], 'nothing is stopped');
  assert.equal(r.calls.length, 0, r.out);
  assert.match(r.out, /runs twice/);
  // a second session that came up between the reads: still no stop, and the reason names it
  const s = staleTeam();
  const late = restartRun(s.p, ['start'], { live: s.live, relist: () => [...s.live, { cwd: COS_DIR(s.p), sessionId: 'cos-late', pid: 5400, name: 'cos-late', status: 'idle' }] });
  assert.deepEqual(late.stops, []);
  assert.equal(late.calls.length, 0, late.out);
  assert.match(late.out, /another session of it is live \(cos-late \(idle\)/);
});

test('hjx.1.6.17: after systemd-run refuses a scope, no plain start follows when the role is live by then, or when the sessions cannot be listed again', () => {
  for (const [relisted, why] of [[(p) => [{ cwd: p.dir('builder'), sessionId: 'came-up', name: 'builder@ex', status: 'idle' }], /no plain start followed: it is live now \(builder@ex \(idle\)/], [() => null, /no plain start followed: the open sessions could not be listed again/]]) {
    const p = project({ roles: [{ id: 'builder', host: 'pc' }] });
    const dir = path.join(p.root, '..', 'bin');
    const sd = fakeBin(dir, 'systemd-run', 'echo "Failed to start transient scope unit: refused" >&2; exit 1');
    const bin = fakeBin(dir, 'claude', 'exit 4');
    const r = TR.revive(p.root, p.team, { ...realDeps(p, { DELIVERY_CLAUDE_BIN: bin }), systemdRun: sd, relist: () => relisted(p) });
    assert.deepEqual(R.ledger(p.root).map((x) => x.type), ['start', 'failed'], 'one start, its failure, and no plain start');
    assert.match(r.lines.join('\n'), why);
  }
});

test('hjx.1.6.17 (rv-198): a role running twice is told to Staffing once per occurrence, with both sessions named, on a start pass only', () => {
  const IB = require('./lib/inbox.js');
  const p = project({ roles: [{ id: 'chief-of-staff', host: 'pc' }, { id: 'staffing', host: 'pc' }, { id: 'builder', host: 'pc' }] });
  const twice = [
    { cwd: p.dir('chief-of-staff'), sessionId: 's-cos', name: 'chief-of-staff@ex', status: 'idle' },
    { cwd: p.dir('staffing'), sessionId: 's-st', name: 'staffing@ex', status: 'idle' },
    { cwd: p.dir('builder'), sessionId: 'b-1', name: 'builder@ex', status: 'idle' },
    { cwd: path.join(p.dir('builder'), 'product'), sessionId: 'b-2', name: 'builder-x', status: 'busy' },
  ];
  run(p, ['check'], { live: twice });
  assert.deepEqual(IB.pending(p.root), [], 'a check tells nobody');
  run(p, ['start'], { live: twice });
  const told = IB.pending(p.root);
  assert.deepEqual(told.map((x) => x.to), ['staffing']);
  assert.match(told[0].entries[0].message, /^builder has two live sessions: builder@ex \(idle\) in .*builder, builder-x \(busy\) in .*product\. One session per role/);
  run(p, ['start'], { live: twice, now: iso(Date.parse(T0) + 15 * 60e3) });
  assert.equal(IB.pending(p.root)[0].entries.length, 1, 'the same pair is told once');
  // the same pair with its statuses flipped and its order swapped is still the same pair (rv-198)
  const flipped = [twice[0], twice[1], { ...twice[3], status: 'idle' }, { ...twice[2], status: 'busy' }];
  run(p, ['start'], { live: flipped, now: iso(Date.parse(T0) + 20 * 60e3) });
  run(p, ['start'], { live: twice, now: iso(Date.parse(T0) + 25 * 60e3) });
  assert.equal(IB.pending(p.root)[0].entries.length, 1, 'a status flip or a reorder is not a new pair');
  const again = twice.map((x) => (x.sessionId === 'b-2' ? { ...x, sessionId: 'b-3', name: 'builder-y' } : x));
  run(p, ['start'], { live: again, now: iso(Date.parse(T0) + 30 * 60e3) });
  assert.equal(IB.pending(p.root)[0].entries.length, 2, 'a new pair is told');
  // a team with no Staffing tells its Chief of Staff
  const q = project({ roles: [{ id: 'chief-of-staff', host: 'pc' }, { id: 'builder', host: 'pc' }] });
  run(q, ['start'], { live: [twice[0], twice[2], twice[3]].map((x) => ({ ...x, cwd: x.cwd.replace(p.dir(''), q.dir('')) })) });
  assert.deepEqual(IB.pending(q.root).map((x) => x.to), ['chief-of-staff']);
});

// ---- a role a user unit serves (hjx.1.6.11.5) ----

const unitHome = (units) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'revive-home-'));
  const dir = R.unitDirOf(home);
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(units)) fs.writeFileSync(path.join(dir, name), body);
  return home;
};
const unitBody = (wd, exec) => `[Unit]\nDescription=a role\n\n[Service]\nWorkingDirectory=${wd}\nExecStart=${exec}\n`;

test('remoteControlUnitFor names the user service whose WorkingDirectory is the role directory and whose ExecStart runs claude remote-control, and no other', () => {
  const p = project();
  const b = p.dir('builder');
  const home = unitHome({
    'a-node.service': unitBody(b, '/usr/bin/node server.js remote-control'),
    'b-other-dir.service': unitBody(p.dir('chief-of-staff') + '-x', '/usr/bin/claude remote-control'),
    'c-builder.service': unitBody(b, '/usr/bin/env "/opt/tools/bin/claude" remote-control --name builder@ex'),
    'd-builder.timer': unitBody(b, '/usr/bin/claude remote-control'),
  });
  assert.equal(R.remoteControlUnitFor(b, { home }), 'c-builder.service');
  assert.equal(R.remoteControlUnitFor(p.dir('chief-of-staff'), { home }), null);
  // systemd's %% is one %, and a - prefix on WorkingDirectory is allowed
  const pct = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'revive-pct-')), 'a%b');
  const h2 = unitHome({ 'x.service': unitBody(`-${pct.replace(/%/g, '%%')}`, '-/usr/bin/claude remote-control') });
  assert.equal(R.remoteControlUnitFor(pct, { home: h2 }), 'x.service');
  // a claude that runs something else is no Remote Control server
  const h3 = unitHome({ 'y.service': unitBody(b, '/usr/bin/claude --print hello') });
  assert.equal(R.remoteControlUnitFor(b, { home: h3 }), null);
  assert.equal(R.remoteControlUnitFor(b, { home: path.join(home, 'none') }), null, 'no unit directory: none');
});

test('the unattended start pass never starts or restarts a unit-served role in a scope: a missing one names its unit, a stale one is not stopped', () => {
  const { p, live } = staleTeam();
  const home = unitHome({ 'cos.service': unitBody(COS_DIR(p), '/usr/bin/claude remote-control'), 'tw.service': unitBody(p.dir('builder'), '/usr/bin/claude remote-control') });
  // the builder is down and holds work through the team's bead in progress; the chief is stale and idle
  const r = TR.main(['start'], { cwd: p.root, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live: live.filter((s) => s.cwd !== p.dir('builder')), prs: [], alive: () => false, configDir: p.config, spawn: spawner().fn, installed: '0.43.74', server: RC_OF_CHIEF, stop: () => { throw new Error('stopped'); }, home, who: { root: p.root, team: p.team, roleId: null } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^Missing: builder \(no session in .*\); not started: it is served by the user unit tw\.service, which is its start path, so no scope is started beside it; the plugin does not start a unit it did not write: start that unit, or replace it with the plugin's own\.$/m, r.out);
  assert.match(r.out, /^Stale: chief-of-staff runs the delivery plugin 0\.43\.55 and 0\.43\.74 is installed; not restarted: served by cos\.service, which the plugin did not write; not restarted: stop and disable cos\.service \(systemctl --user disable --now cos\.service; the plugin never changes it\), then install the plugin's own: node \S+delivery\.js host-manager\.js install-role --project \S+\.$/m, r.out);
  assert.deepEqual(R.ledger(p.root).filter((x) => /start|restart/.test(x.type)), []);
});

test('force: a running role on the installed plugin is restarted through the stale-session path; without force it is not', () => {
  const { p, live } = staleTeam({ version: '0.43.74' });
  bridgeFile(p, { pid: 5200, sessionId: 'sess-builder', cwd: p.dir('builder'), bridgeSessionId: 'session_b' });
  const server = (pid) => (pid === 5200 ? { pid: 5300, self: false } : RC_OF_CHIEF(pid));
  const none = restartRun(p, ['start'], { live, server });
  assert.deepEqual(none.stops, []);
  const spawn = spawner();
  const stops = [];
  const r = TR.revive(p.root, p.team, { start: true, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live, prs: [], alive: () => false, configDir: p.config, spawn: spawn.fn, installed: '0.43.74', server, stop: (s, c) => { stops.push([s, c]); return true; }, force: ['builder'], sdFetch: fakeDirectory().fetch });
  assert.deepEqual(stops, [[5300, 5200]]);
  assert.deepEqual(spawn.calls.map((c) => c.args), [['remote-control', '--name', 'builder@ex', '--session-id', 'session_b', '--permission-mode', 'auto']]);
  assert.match(r.lines.join('\n'), /^Restarted: builder on 0\.43\.74 \(pid 4001\): stop its Remote Control server \(pid 5300\)/m);
  const row = R.ledger(p.root).find((x) => x.type === 'restart');
  assert.equal(row.forced, true);
  assert.equal(row.session_id, 'session_b');
});

test('restartOnly (migrate --apply): only the confirmed session is restarted; another stale idle one is not stopped, a missing role is not started, no roster or twice note is written', () => {
  const { p, live } = staleTeam();
  register(p, 'builder', { plugin_version: '0.43.55' });
  bridgeFile(p, { pid: 5200, sessionId: 'sess-builder', cwd: p.dir('builder'), bridgeSessionId: 'session_b' });
  const server = (pid) => (pid === 5200 ? { pid: 5300, self: false } : RC_OF_CHIEF(pid));
  const go = (liveNow, extra) => {
    const spawn = spawner();
    const stops = [];
    const r = TR.revive(p.root, p.team, { start: true, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live: liveNow, prs: [], alive: () => false, configDir: p.config, spawn: spawn.fn, installed: '0.43.74', server, stop: (s, c) => { stops.push([s, c]); return true; }, force: ['builder'], sdFetch: fakeDirectory().fetch, ...extra });
    return { r, stops, calls: spawn.calls };
  };
  // the chief runs 0.43.55 and is idle: a plain start pass would restart it too
  const all = go(live, {});
  assert.deepEqual(all.stops.sort(), [[5000, 5100], [5300, 5200]]);
  fs.rmSync(path.join(p.root, '.delivery', 'watchdog'), { recursive: true, force: true });
  const rosterFile = path.join(p.root, '.delivery', 'team', 'roster.json');
  fs.writeFileSync(rosterFile, JSON.stringify({ instances: Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(rosterFile, 'utf8')).instances).map(([k, v]) => [k, { ...v, remote_session_id: null }])) }));
  const rosterOne = fs.readFileSync(rosterFile, 'utf8');
  const one = go(live, { restartOnly: ['builder'] });
  assert.equal(fs.readFileSync(rosterFile, 'utf8'), rosterOne, 'no roster write');
  assert.deepEqual(one.stops, [[5300, 5200]], 'only the confirmed session is stopped');
  assert.deepEqual(one.calls.map((c) => c.args[2]), ['builder@ex']);
  assert.deepEqual(Object.keys(one.r.restarted), ['builder']);
  // the chief is missing and holds work: a start pass would start it; restartOnly starts nothing but the restart
  fs.rmSync(path.join(p.root, '.delivery', 'watchdog'), { recursive: true, force: true });
  const rosterBefore = fs.readFileSync(path.join(p.root, '.delivery', 'team', 'roster.json'), 'utf8');
  const miss = go(live.filter((s) => s.cwd !== COS_DIR(p)), { restartOnly: ['builder'] });
  assert.deepEqual(miss.calls.map((c) => c.args[2]), ['builder@ex'], 'the missing chief is not started');
  assert.deepEqual(miss.r.started, {});
  assert.equal(fs.readFileSync(path.join(p.root, '.delivery', 'team', 'roster.json'), 'utf8'), rosterBefore);
  // another pass restarted it onto the installed plugin while the question was open: forced or not, it is left
  fs.rmSync(path.join(p.root, '.delivery', 'watchdog'), { recursive: true, force: true });
  register(p, 'builder', { plugin_version: '0.43.74' });
  const cur = go(live, { restartOnly: ['builder'] });
  assert.deepEqual(cur.stops, []);
  assert.deepEqual(cur.calls, []);
  assert.match(cur.r.restarted.builder.why, /already runs the installed plugin 0\.43\.74 \(0\.43\.74\)/);
  // a session whose version was never recorded is not said to run the installed plugin
  fs.rmSync(path.join(p.root, '.delivery', 'watchdog'), { recursive: true, force: true });
  const rf = JSON.parse(fs.readFileSync(rosterFile, 'utf8'));
  delete rf.instances.builder.plugin_version;
  fs.writeFileSync(rosterFile, JSON.stringify(rf));
  const none = go(live, { restartOnly: ['builder'] });
  assert.deepEqual(none.stops, []);
  assert.match(none.r.restarted.builder.why, /its plugin version is not recorded, so it is not known to be older; not restarted/);
});

// jpqb.2.1: a confirmed restart stops one server and starts one, so the host's limit never holds it, even full
test('restartOnly at the limit', () => {
  const { p, live } = staleTeam();
  register(p, 'builder', { plugin_version: '0.43.55' });
  bridgeFile(p, { pid: 5200, sessionId: 'sess-builder', cwd: p.dir('builder'), bridgeSessionId: 'session_b' });
  const server = (pid) => (pid === 5200 ? { pid: 5300, self: false } : RC_OF_CHIEF(pid));
  const team = { ...p.team, budget: { role_servers_cap: 2 } };
  const ps = () => '  1 /sbin/init\n  5000 /usr/bin/claude remote-control --name chief-of-staff@ex --spawn same-dir --capacity 1\n  5300 /usr/bin/claude remote-control --name builder@ex --spawn same-dir --capacity 1\n';
  const spawn = spawner();
  const stops = [];
  const r = TR.revive(p.root, team, { start: true, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live, prs: [], alive: () => false, configDir: p.config, spawn: spawn.fn, installed: '0.43.74', server, stop: (s, c) => { stops.push([s, c]); return true; }, force: ['builder'], sdFetch: fakeDirectory().fetch, restartOnly: ['builder'], ps });
  assert.deepEqual(stops, [[5300, 5200]], 'one server stopped');
  assert.deepEqual(spawn.calls.map((c) => c.args[2]), ['builder@ex'], 'one server started: the count stays 2');
  assert.deepEqual(Object.keys(r.restarted), ['builder']);
  assert.doesNotMatch(r.lines.join('\n'), /Not started|limit/);
  assert.deepEqual(R.ledger(p.root).filter((x) => x.type === 'held'), []);
});

test('restartOnly writes no running-twice note: a role found twice is told on a start pass, not on a confirmed single restart', () => {
  const twice = (extra) => {
    const { p, live } = staleTeam();
    const both = [...live, { cwd: p.dir('builder'), sessionId: 'sess-builder-2nd', pid: 5400, name: 'builder@ex', status: 'idle' }];
    TR.revive(p.root, p.team, { start: true, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live: both, prs: [], alive: () => false, configDir: p.config, spawn: spawner().fn, installed: '0.43.74', server: RC_OF_CHIEF, stop: () => true, sdFetch: fakeDirectory().fetch, ...extra });
    return R.ledger(p.root).filter((x) => x.type === 'twice');
  };
  assert.equal(twice({}).length, 1, 'a start pass tells it');
  assert.equal(twice({ restartOnly: ['chief-of-staff'] }).length, 0);
});

// A stale session outside a user unit is stopped only after the directory is read: unreadable, or its
// scope (the unit of its last start or restart in the ledger) held by another owner or removed, nothing
// is stopped, a restart-refused row says why, and no start cap counts it.
test('the stale-session replace reads the directory before the stop: down, a scope another owner holds or a removed scope stop nothing; the plugin\'s own scope, or no known scope, restarts', () => {
  const SCOPE = 'delivery-role-chief-of-staff-1763000000000';
  const OTHER = 'delivery-host-manager-tick.timer';
  const go = (dir, { scoped = true, later = null } = {}) => {
    const { p, live } = staleTeam();
    if (scoped) R.record(p.root, { type: 'start', at: new Date(Date.parse(T0) - 2 * 86400e3).toISOString(), instance: 'chief-of-staff', pid: 5100, unit: SCOPE });
    if (later) R.record(p.root, { type: 'start', at: new Date(Date.parse(T0) - 86400e3).toISOString(), instance: 'chief-of-staff', ...later });
    const r = restartRun(p, ['start'], { live, dir });
    const refused = R.ledger(p.root).filter((x) => x.type === 'restart-refused');
    const restarted = R.ledger(p.root).filter((x) => x.type === 'restart');
    return { r, refused, restarted };
  };
  const notStopped = (x, re) => {
    assert.deepEqual(x.r.stops, [], x.r.out);
    assert.equal(x.r.calls.length, 0, x.r.out);
    assert.equal(x.restarted.length, 0);
    assert.equal(x.refused.length, 1);
    assert.match(x.refused[0].why, re);
    assert.match(x.r.out, /its session was not restarted: /, x.r.out);
    assert.match(x.r.out, re, x.r.out);
  };
  notStopped(go(fakeDirectory({ down: true })), /could not be reached .*a restart of a running session is not made without reading the directory first/);
  notStopped(go(fakeDirectory({ down: true }), { scoped: false }), /could not be reached/);
  const held = fakeDirectory({ entries: [{ name: `${SCOPE}.scope`, url: 'http://x', owner: 'colombod' }] });
  notStopped(go(held), /owned by "colombod", not by the delivery plugin, so the plugin does not restart it/);
  assert.equal(held.entry(`${SCOPE}.scope`).owner, 'colombod');
  const removed = fakeDirectory({ entries: [SD.entryFor(OTHER)], registered: [`${SCOPE}.scope`, OTHER] });
  notStopped(go(removed), /was removed from the service directory/);
  assert.equal(removed.entry(`${SCOPE}.scope`), null, 'not registered again');
  // a later start that failed ran nothing: the scope is still the one before it
  notStopped(go(fakeDirectory({ entries: [{ name: `${SCOPE}.scope`, url: 'http://x', owner: 'colombod' }] }), { later: { unit: 'delivery-role-chief-of-staff-1.service', via: 'unit', error: 'failed' } }), /owned by "colombod"/);
  // the last start went through a user unit: that names no scope, so an entry on that unit's name is not this check's
  const viaUnit = go(fakeDirectory({ entries: [{ name: 'delivery-role-chief-of-staff-1.service', url: 'http://x', owner: 'colombod' }] }), { scoped: false, later: { unit: 'delivery-role-chief-of-staff-1.service', via: 'unit' } });
  assert.deepEqual(viaUnit.r.stops, [[5000, 5100]], viaUnit.r.out);
  for (const [what, x] of [['its own entry', go(fakeDirectory({ entries: [SD.entryFor(`${SCOPE}.scope`)] }))], ['no known scope', go(fakeDirectory(), { scoped: false })]]) {
    assert.deepEqual(x.r.stops, [[5000, 5100]], what);
    assert.equal(x.r.calls.length, 1, what);
    assert.equal(x.restarted.length, 1, what);
    assert.equal(x.refused.length, 0, what);
  }
});

// ---- the plugin's own role unit, and a unit someone else wrote (hjx.1.6.10.1.2.1) ----

// the ExecStart the plugin writes for a role's unit: its launcher runs host-manager.js run-session
const pluginExec = (root, instance) => `/usr/bin/env node ${path.join(root, '.delivery', 'bin', 'delivery.js')} host-manager.js run-session --project ${root} --instance ${instance}`;

test('servingUnits reads systemd\'s %h, ~ and %% in WorkingDirectory and ExecStart, and quoted words: the shape of a real hand-written Chief of Staff unit', () => {
  const home = unitHome({});
  const cos = path.join(home, 'workspaces', 'acme-team', 'chief-of-staff');
  const dir = R.unitDirOf(home);
  fs.writeFileSync(path.join(dir, 'claude-rc-chief-of-staff.service'), '[Unit]\nDescription=cos\n\n[Service]\nWorkingDirectory=%h/workspaces/acme-team/chief-of-staff\nExecStart=%h/.local/bin/claude remote-control --name "Chief of Staff" --permission-mode auto\nRestart=always\n');
  assert.deepEqual(R.servingUnits(cos, { home }), [{ unit: 'claude-rc-chief-of-staff.service', written: false }]);
  const h2 = unitHome({ 'tilde.service': '[Service]\nWorkingDirectory=~/workspaces/acme-team/chief-of-staff\nExecStart=/usr/bin/env "%h/bin/claude" "remote-control"\n' });
  assert.deepEqual(R.servingUnits(path.join(h2, 'workspaces', 'acme-team', 'chief-of-staff'), { home: h2 }), [{ unit: 'tilde.service', written: false }]);
  // %% is one %, so %%h is a directory named %h, not the home
  const h3 = unitHome({ 'pct.service': '[Service]\nWorkingDirectory=/srv/%%h/cos\nExecStart=/usr/bin/claude remote-control\n' });
  assert.deepEqual(R.servingUnits('/srv/%h/cos', { home: h3 }), [{ unit: 'pct.service', written: false }]);
  assert.deepEqual(R.servingUnits(path.join(h3, 'cos'), { home: h3 }), []);
  // a quoted name holding the word remote-control is no Remote Control server
  const h4 = unitHome({ 'q.service': `[Service]\nWorkingDirectory=${cos}\nExecStart=/usr/bin/claude --print "remote-control"\n` });
  assert.deepEqual(R.servingUnits(cos, { home: h4 }), [], 'a print of the words is not a server');
});

test('a unit the plugin did not write that is neither enabled nor active no longer serves its directory; enabled, active or unknown, it does, and the reads are systemctl is-enabled and is-active only', () => {
  const p = project();
  const cos = COS_DIR(p);
  const home = unitHome({ 'claude-rc-cos.service': unitBody(cos, '/usr/bin/claude remote-control'), 'delivery-role-chief-of-staff-1234abcd.service': unitBody(cos, pluginExec(p.root, 'chief-of-staff')) });
  const sd = (enabled, active) => {
    const calls = [];
    const exec = (cmd, args) => {
      calls.push([cmd, ...args].join(' '));
      const out = args[1] === 'is-enabled' ? enabled : active;
      if (out === 'enabled' || out === 'active') return `${out}\n`;
      const e = new Error('Command failed'); e.stdout = out === null ? '' : `${out}\n`; throw e;
    };
    return { exec, calls };
  };
  const hand = (s) => R.servingUnits(cos, { home, exec: s.exec }).filter((u) => !u.written).map((u) => u.unit);
  const after = sd('disabled', 'inactive');
  assert.deepEqual(hand(after), [], 'stopped and disabled: no longer a start path');
  assert.ok(after.calls.every((c) => /^systemctl --user is-(enabled|active) claude-rc-cos\.service$/.test(c)), after.calls.join(' | '));
  assert.deepEqual(hand(sd('disabled', 'failed')), []);
  assert.deepEqual(hand(sd('enabled', 'inactive')), ['claude-rc-cos.service'], 'enabled: it starts at the next boot');
  assert.deepEqual(hand(sd('disabled', 'active')), ['claude-rc-cos.service'], 'running');
  assert.deepEqual(hand(sd(null, null)), ['claude-rc-cos.service'], 'unknown state: still taken as serving');
  // the plugin's own unit rests inactive between its runs by design: it stays the start path
  assert.deepEqual(R.servingUnits(cos, { home, exec: sd('disabled', 'inactive').exec }).filter((u) => u.written).map((u) => u.unit), ['delivery-role-chief-of-staff-1234abcd.service']);
});

test('servingUnits names every user service that serves a role directory: one running claude remote-control is not the plugin\'s, one running run-session is', () => {
  const p = project();
  const cos = COS_DIR(p);
  const home = unitHome({
    'claude-rc-chief-of-staff.service': unitBody(cos, '/usr/bin/claude remote-control --name cos'),
    'delivery-role-chief-of-staff-1234abcd.service': unitBody(cos, pluginExec(p.root, 'chief-of-staff')),
    'other.service': unitBody(cos, '/usr/bin/node something.js run-session'),
  });
  assert.deepEqual(R.servingUnits(cos, { home }), [
    { unit: 'claude-rc-chief-of-staff.service', written: false },
    { unit: 'delivery-role-chief-of-staff-1234abcd.service', written: true },
  ]);
  // the plugin's unit alone serves it, and the shared helper names it as the role's start path
  const h2 = unitHome({ 'delivery-role-chief-of-staff-1234abcd.service': unitBody(cos, pluginExec(p.root, 'chief-of-staff')) });
  assert.equal(R.remoteControlUnitFor(cos, { home: h2 }), 'delivery-role-chief-of-staff-1234abcd.service');
  assert.deepEqual(R.servingUnits(p.dir('builder'), { home }), []);
});

test('a missing role the plugin\'s own unit serves is started through that unit, never in a scope; a unit someone else wrote beside it starts nothing', () => {
  const p = project();
  register(p, 'chief-of-staff', { plugin_version: '0.43.74' });
  const unit = 'delivery-role-chief-of-staff-1234abcd.service';
  const home = unitHome({ [unit]: unitBody(COS_DIR(p), pluginExec(p.root, 'chief-of-staff')) });
  const spawn = spawner();
  const units = [];
  const live = [{ cwd: p.dir('builder'), sessionId: 'sess-builder', pid: 5200, name: 'builder@ex', status: 'idle' }];
  const deps = (extra) => ({ start: true, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live, prs: [], alive: () => false, configDir: p.config, spawn: spawn.fn, installed: '0.43.74', home, startUnit: (u) => units.push(u), settle: null, ...extra });
  const r = TR.revive(p.root, p.team, deps());
  assert.deepEqual(spawn.calls, [], 'no scope, no plain start');
  assert.deepEqual(units, [unit]);
  assert.match(r.lines.join('\n'), /^Started: chief-of-staff through its user unit delivery-role-chief-of-staff-1234abcd\.service/m, r.lines.join('\n'));
  const row = R.ledger(p.root).find((x) => x.type === 'start');
  assert.equal(row.unit, unit);
  assert.equal(row.via, 'unit');
  // the start caps hold for a start through the unit as for any other: not again within the hour
  const again = TR.revive(p.root, p.team, deps({ now: iso(Date.parse(T0) + 60e3) }));
  assert.deepEqual(units, [unit]);
  assert.match(again.lines.join('\n'), /^Missing: chief-of-staff .*held: started/m, again.lines.join('\n'));
  // a hand-written unit serving the same directory: two start paths, so the plugin uses neither
  const q = project();
  const h2 = unitHome({ 'claude-rc-cos.service': unitBody(COS_DIR(q), '/usr/bin/claude remote-control'), [unit]: unitBody(COS_DIR(q), pluginExec(q.root, 'chief-of-staff')) });
  const units2 = [];
  const r2 = TR.revive(q.root, q.team, { ...deps({ home: h2, configDir: q.config, live: [], startUnit: (u) => units2.push(u) }) });
  assert.deepEqual(units2, []);
  assert.deepEqual(spawn.calls.filter((c) => c.cwd === COS_DIR(q)), []);
  assert.match(r2.lines.join('\n'), /^Missing: chief-of-staff .*not started: it is served by the user unit claude-rc-cos\.service, which the delivery plugin did not write, and by the plugin's own delivery-role-chief-of-staff-1234abcd\.service: two start paths for one role directory; stop and disable claude-rc-cos\.service/m, r2.lines.join('\n'));
});

// owner rule, 2026-12-21: mixed versions are never allowed. A missing role is not started from a folder on another
// plugin version than the team's newest, or with none installed, or when the versions cannot be read.
test('team-revive.js start holds a missing role whose folder is on another version than the team\'s newest, has no install, or whose versions cannot be read', () => {
  const { writeInstalls } = require('./testing/installs.js');
  const live = [{ cwd: '', sessionId: 's-cos', name: 'chief-of-staff@ex' }];
  const startWith = (p) => run(p, ['start'], { live: [{ ...live[0], cwd: p.dir('chief-of-staff') }], env: { DELIVERY_ROLE_ID: 'chief-of-staff' }, who: { root: p.root, team: p.team, roleId: 'chief-of-staff' } });
  // all on one version: the builder starts
  const ok = project();
  assert.equal(startWith(ok).calls.length, 1);
  // the builder's folder is older than the chief's: nothing starts, the line says why and names the fix
  const mixed = project();
  writeInstalls(mixed.config, [mixed.dir('builder')], '0.65.17');
  const m = startWith(mixed);
  assert.equal(m.calls.length, 0, m.out);
  assert.match(m.out, /Missing: builder .*held: .*has the delivery plugin 0\.65\.17 while the team's newest install is 0\.65\.18.*upgrade-teams\.js --project /);
  // check and a dry run say the same, and start nothing
  assert.match(run(mixed, ['check']).out, /held: .*newest install is 0\.65\.18/);
  assert.match(run(mixed, ['start', '--dry-run'], { live: [{ ...live[0], cwd: mixed.dir('chief-of-staff') }] }).out, /held: .*newest install is 0\.65\.18/);
  // no install at all for the folder
  const none = project();
  writeInstalls(none.config, [none.dir('builder')], { [none.dir('builder')]: null });
  const n = startWith(none);
  assert.equal(n.calls.length, 0);
  assert.match(n.out, /held: the delivery plugin is not installed for \S+builder \(local scope\)/);
  // the record cannot be read: fail closed
  const bad = project();
  fs.writeFileSync(path.join(bad.config, 'plugins', 'installed_plugins.json'), '{ nope');
  const b = startWith(bad);
  assert.equal(b.calls.length, 0);
  assert.match(b.out, /held: the plugin install record cannot be read/);
  // a version check that itself throws holds the start too
  const boom = project();
  const t = TR.revive(boom.root, boom.team, { start: true, cwd: boom.root, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live: [], prs: [], alive: () => false, configDir: boom.config, spawn: () => { throw new Error('must not start'); }, versionProblem: () => { throw new Error('disk gone'); } });
  assert.match(t.lines.join('\n'), /held: its plugin version could not be read \(disk gone\)/);
});

test('team-revive.js check on a paused product with an old folder prints the pause and the version reason', () => {
  const { writeInstalls } = require('./testing/installs.js');
  const p = project();
  writeInstalls(p.config, [p.dir('builder')], '0.65.17');
  const r = run(p, ['check'], { pause: () => ({ paused: true }), live: [] });
  assert.match(r.out, /Paused by the owner/);
  assert.match(r.out, /Version: builder \(paused as well\): .*0\.65\.17/);
  const clean = run(project(), ['check'], { pause: () => ({ paused: true }) });
  assert.doesNotMatch(clean.out, /Version:/);
});

// 0.65.22 (N1): a session the plugin's own user unit serves was never restarted by the automatic upgrade or the
// watchdog's pass ("the owner's restart restarts it"), so the host stayed on two versions until a person acted.
// An idle one is now restarted through its unit by any pass but one run inside that very session, within the caps.
const OWN_UNIT = 'delivery-role-chief-of-staff-abc12345.service';
const ownUnit = () => ({ unit: OWN_UNIT, written: true, hand: [], own: [OWN_UNIT] });
function unitRun(p, live, { env = { DELIVERY_HOST: 'pc' }, restartOnly, now = T0, calls = [] } = {}) {
  const r = TR.revive(p.root, p.team, { start: true, env, now, bd: store(BUSY), live, prs: [], alive: () => false, configDir: p.config, installed: '0.43.74', unitOf: () => ownUnit(), restartUnit: (u) => calls.push(u), relist: () => live, ...(restartOnly ? { restartOnly } : {}) });
  return { ...r, calls };
}

test('N1: an idle session on an older version, served by the plugin\'s own unit, is restarted through that unit by the watchdog\'s pass and by the upgrade\'s restartOnly pass', () => {
  const { p, live } = staleTeam();
  const r = unitRun(p, live);
  assert.deepEqual(r.calls, [OWN_UNIT]);
  assert.match(r.lines.join('\n'), /^Restarted: chief-of-staff on 0\.43\.74: systemctl --user restart delivery-role-chief-of-staff-abc12345\.service/m);
  const row = R.ledger(p.root).find((x) => x.type === 'restart');
  assert.equal(row.via, 'unit');
  assert.equal(row.unit, OWN_UNIT);
  assert.equal(row.from_session, 'sess-chief-of-staff');
  assert.doesNotMatch(r.lines.join('\n'), /owner's restart/);
  const q = staleTeam();
  const up = unitRun(q.p, q.live, { restartOnly: ['chief-of-staff'] });
  assert.deepEqual(up.calls, [OWN_UNIT], 'the upgrade restarts it the same way');
});

test('N1: the session that runs the pass is never restarted from inside, a busy one waits, and a second pass inside the hour restarts nothing again', () => {
  const { p, live } = staleTeam();
  const self = unitRun(p, live, { env: { DELIVERY_HOST: 'pc', DELIVERY_ROLE: 'chief-of-staff' } });
  assert.deepEqual(self.calls, []);
  assert.match(self.lines.join('\n'), /^Stale: chief-of-staff .*not restarted: this pass runs inside it/m);
  const b = staleTeam({ status: 'busy' });
  const busy = unitRun(b.p, b.live);
  assert.deepEqual(busy.calls, []);
  assert.match(busy.lines.join('\n'), /it is busy; it is restarted only when idle/);
  const c = staleTeam();
  assert.deepEqual(unitRun(c.p, c.live).calls, [OWN_UNIT]);
  const again = unitRun(c.p, c.live);
  assert.deepEqual(again.calls, [], 'a session that comes back still old is not restarted in a loop');
  assert.match(again.lines.join('\n'), /one start an hour|not tried again/);
});

// 0.65.24: on a team the owner paused, the Chief of Staff (up under the pause as the owner's channel) stayed on the
// older version: the pause held every restart. The pause means no session is started or woken and no work moves; a
// session already running and idle being restarted onto the installed plugin through its own unit is none of those.
function pausedUnitRun(p, live, { restartOnly, calls = [], starts = [], spawned = [], now = T0, pause = () => ({ paused: true }) } = {}) {
  const r = TR.revive(p.root, p.team, { start: true, env: { DELIVERY_HOST: 'pc' }, now, bd: store(BUSY), live, prs: [], alive: () => false, configDir: p.config, installed: '0.43.74', unitOf: () => ownUnit(), restartUnit: (u) => calls.push(u), startUnit: (u) => starts.push(u), spawn: (...a) => { spawned.push(a); return 4001; }, relist: () => live, pause, versionProblem: () => null, ...(restartOnly ? { restartOnly } : {}) });
  return { ...r, calls, starts, spawned, out: r.lines.join('\n') };
}

test('0.65.24: under the owner\'s pause an idle running session on an older version, served by the plugin\'s own unit, is restarted through it by the pass and by the upgrade\'s restartOnly pass', () => {
  const { p, live } = staleTeam();
  const r = pausedUnitRun(p, live);
  assert.deepEqual(r.calls, [OWN_UNIT], r.out);
  assert.match(r.out, /^Paused by the owner: no role session is started or woken; a session already running and idle on an older plugin is restarted onto the installed one through its own unit, which starts no work\.$/m);
  assert.match(r.out, /^Restarted: chief-of-staff on 0\.43\.74: systemctl --user restart delivery-role-chief-of-staff-abc12345\.service.*\(under the owner's pause: it was running and idle, and the restart starts no work\)\.$/m);
  assert.doesNotMatch(r.out, /not restarted now \(paused\)/);
  assert.equal(R.ledger(p.root).find((x) => x.type === 'restart').via, 'unit');
  const q = staleTeam();
  const up = pausedUnitRun(q.p, q.live, { restartOnly: ['chief-of-staff'] });
  assert.deepEqual(up.calls, [OWN_UNIT], up.out);
});

// Tenth finding of the review of 0.65.24: a unit restart that does not take (the unit's run-session found its session
// live and left it) holds nothing beyond the start caps, so a later pass tries again. Under the owner's pause that
// was a restart of his only channel each hour, up to the day's cap.
test('under the owner\'s pause a restart onto the installed version is made once: one that did not take is not made again while the pause holds', () => {
  const { p, live } = staleTeam();
  const later = (h) => new Date(Date.parse(T0) + h * 3600e3).toISOString();
  const first = pausedUnitRun(p, live);
  assert.deepEqual(first.calls, [OWN_UNIT], first.out);
  const row = R.ledger(p.root).find((x) => x.type === 'restart');
  assert.deepEqual([row.to, row.under_pause, row.from_session], ['0.43.74', true, 'sess-chief-of-staff']);
  // the same session is still open, on the older version, hours later: not restarted again under the pause
  for (const h of [2, 5, 9]) {
    const again = pausedUnitRun(p, live, { now: later(h) });
    assert.deepEqual(again.calls, [], `${h} h later: ${again.out}`);
    assert.match(again.out, /^Stale: chief-of-staff .*held: a restart onto 0\.43\.74 was made .* and it still runs .*; under the owner's pause a version is tried once, so it waits for the pause to lift or for the next version/m, again.out);
    // the upgrade's own restart pass holds the same way
    assert.deepEqual(pausedUnitRun(p, live, { now: later(h), restartOnly: ['chief-of-staff'] }).calls, []);
  }
  assert.equal(R.ledger(p.root).filter((x) => x.type === 'restart').length, 1);
  // A restart that failed to be made (systemctl answered with an error) is not the version's one attempt (second
  // review, F6): it is made again, held by the caps of any start: one an hour ...
  const f = staleTeam();
  const failingAt = (now) => TR.revive(f.p.root, f.p.team, { start: true, env: { DELIVERY_HOST: 'pc' }, now, bd: store(BUSY), live: f.live, prs: [], alive: () => false, configDir: f.p.config, installed: '0.43.74', unitOf: () => ownUnit(), restartUnit: () => { throw new Error('Job for the unit failed'); }, relist: () => f.live, pause: () => ({ paused: true }), versionProblem: () => null });
  const failedRows = () => R.ledger(f.p.root).filter((x) => x.type === 'restart-failed');
  assert.match(failingAt(T0).lines.join('\n'), /restart .* failed: Job for the unit failed/);
  assert.equal(failedRows()[0].under_pause, true);
  const within = pausedUnitRun(f.p, f.live, { now: later(0.5) });
  assert.deepEqual(within.calls, [], within.out);
  assert.match(within.out, /^Stale: chief-of-staff .*held: started .*; the next start is after .* \(one start an hour\)/m, within.out);
  assert.doesNotMatch(within.out, /a version is tried once/);
  // ... and the day's cap: it fails each time it is made, and after the cap it is not made again that day
  let h = 1;
  for (; failedRows().length < require('./lib/watchdog.js').DAILY_CAP; h += 1.5) assert.match(failingAt(later(h)).lines.join('\n'), /restart .* failed: Job for the unit failed/, `${h} h later`);
  assert.ok(h < 24, 'the cap is reached within the day');
  const capped = pausedUnitRun(f.p, f.live, { now: later(h) });
  assert.deepEqual(capped.calls, [], capped.out);
  assert.match(capped.out, /^Stale: chief-of-staff .*held: started the most times a day allows/m, capped.out);
  // the next day the service manager answers: the restart is made, and that one is the version's one attempt
  const made = pausedUnitRun(f.p, f.live, { now: later(h + 24) });
  assert.deepEqual(made.calls, [OWN_UNIT], made.out);
  const after = pausedUnitRun(f.p, f.live, { now: later(h + 30) });
  assert.deepEqual(after.calls, [], after.out);
  assert.match(after.out, /under the owner's pause a version is tried once/);
  // with the pause lifted the next pass tries again, as it did
  const lifted = pausedUnitRun(p, live, { now: later(10), pause: () => ({ paused: false }) });
  assert.deepEqual(lifted.calls, [OWN_UNIT], lifted.out);
  // and under the pause a newer installed version is tried once more
  const g = staleTeam();
  assert.deepEqual(pausedUnitRun(g.p, g.live).calls, [OWN_UNIT]);
  const units = [];
  const newer = TR.revive(g.p.root, g.p.team, { start: true, env: { DELIVERY_HOST: 'pc' }, now: later(12), bd: store(BUSY), live: g.live, prs: [], alive: () => false, configDir: g.p.config, installed: '0.43.75', unitOf: () => ownUnit(), restartUnit: (u) => units.push(u), relist: () => g.live, pause: () => ({ paused: true }), versionProblem: () => null });
  assert.match(newer.lines.join('\n'), /^Restarted: chief-of-staff on 0\.43\.75/m);
  assert.equal(units[0], OWN_UNIT, 'restarted through its unit (the builder, now older too, after it)');
});

test('0.65.24: under the owner\'s pause a missing role is still not started, a busy session waits, and a session outside a unit or the owner\'s restart of a current one waits for the pause', () => {
  // the builder is not running: its unit is not started, nothing is spawned
  const { p, live } = staleTeam();
  const r = pausedUnitRun(p, live.filter((s) => s.sessionId !== 'sess-builder'));
  assert.deepEqual(r.starts, [], r.out);
  assert.deepEqual(r.spawned, [], r.out);
  assert.match(r.out, /Missing: builder .*not started now \(paused\)/);
  // busy: waits for idle, under the pause as without it
  const b = staleTeam({ status: 'busy' });
  const busy = pausedUnitRun(b.p, b.live);
  assert.deepEqual(busy.calls, [], busy.out);
  assert.match(busy.out, /^Stale: chief-of-staff .*held: it is busy; it is restarted only when idle/m);
  // a session outside a unit: its server is not stopped while paused
  const c = staleTeam();
  const rc = restartRun(c.p, ['start'], { live: c.live, pause: () => ({ paused: true }) });
  assert.equal(rc.stops.length, 0, rc.out);
  assert.equal(rc.calls.length, 0, rc.out);
  // the owner's restart of a session already on the installed plugin (host-manager.js restart): waits for the pause
  const d = staleTeam({ version: '0.43.74' });
  const forced = TR.revive(d.p.root, d.p.team, { start: true, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live: d.live, prs: [], alive: () => false, configDir: d.p.config, installed: '0.43.74', loadedVersion: () => '0.43.74', unitOf: () => ownUnit(), restartUnit: () => { throw new Error('must not restart'); }, relist: () => d.live, pause: () => ({ paused: true }), force: ['chief-of-staff'], versionProblem: () => null });
  assert.match(forced.lines.join('\n'), /held: the owner has paused the work, and it already runs the installed plugin/);
  // a pause that cannot be read restarts nothing
  const e = staleTeam();
  const unread = TR.revive(e.p.root, e.p.team, { start: true, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live: e.live, prs: [], alive: () => false, configDir: e.p.config, installed: '0.43.74', unitOf: () => ownUnit(), restartUnit: () => { throw new Error('must not restart'); }, relist: () => e.live, pause: () => { throw new Error('goal sheet damaged'); }, versionProblem: () => null });
  assert.match(unread.lines.join('\n'), /not restarted now \(the owner's pause could not be read\)/);
});

test('N1: a unit restart that fails after stopping the session counts toward the caps: the next pass restarts nothing and says why', () => {
  const { p, live } = staleTeam();
  const calls = [];
  const pass = () => TR.revive(p.root, p.team, { start: true, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live, prs: [], alive: () => false, configDir: p.config, installed: '0.43.74', unitOf: () => ownUnit(), restartUnit: (u) => { calls.push(u); throw new Error('Job failed'); }, relist: () => live });
  const first = pass();
  assert.deepEqual(calls, [OWN_UNIT]);
  assert.match(first.lines.join('\n'), /systemctl --user restart delivery-role-chief-of-staff-abc12345\.service failed: Job failed/);
  const row = R.ledger(p.root).find((x) => x.type === 'restart-failed');
  assert.equal(row.stopped, 'maybe', 'the row says the session may have been stopped, which the caps count');
  const second = pass();
  assert.deepEqual(calls, [OWN_UNIT], 'a second pass restarts nothing');
  assert.match(second.lines.join('\n'), /one start an hour/);
});

test('N2: a stale session is named by the version the folder\'s history says it loaded, or "an older version (not recorded)", never the roster\'s number', () => {
  const { p, live } = staleTeam({ version: '0.62.0' });
  const known = TR.revive(p.root, p.team, { start: false, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live, prs: [], alive: () => false, configDir: p.config, installed: '0.43.74', loadedVersion: () => '0.43.73' });
  assert.match(known.lines.join('\n'), /Stale: chief-of-staff runs the delivery plugin 0\.43\.73 and 0\.43\.74 is installed/);
  const unknown = TR.revive(p.root, p.team, { start: false, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live, prs: [], alive: () => false, configDir: p.config, installed: '0.43.74', loadedVersion: () => require('./lib/plugin-version.js').OLDER_UNRECORDED });
  assert.match(unknown.lines.join('\n'), /Stale: chief-of-staff runs an older version of the delivery plugin \(not recorded\) and 0\.43\.74 is installed/);
  assert.doesNotMatch(unknown.lines.join('\n'), /0\.62\.0/);
  // the history knows nothing: an OLDER roster number still decides "stale", and is never shown
  const old = staleTeam({ version: '0.40.0' });
  const none = TR.revive(old.p.root, old.p.team, { start: false, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live: old.live, prs: [], alive: () => false, configDir: old.p.config, installed: '0.43.74', loadedVersion: () => null });
  assert.match(none.lines.join('\n'), /Stale: chief-of-staff/, 'the older roster number makes it stale');
  assert.doesNotMatch(none.lines.join('\n'), /0\.40\.0/, 'the roster number is not shown when the history knows nothing');
});

// Real case, 2026-12-23: five releases in one day used up the day's starts, and the Chief of Staff's session stayed on
// the older version until the next day. Each pass here is 20 minutes after the last, each a release.
test('a restart that moved the session onto a new release and took effect uses up neither the day\'s starts nor the hour: ten releases in a day are all taken', () => {
  const { p, live } = staleTeam();
  const units = [];
  const pass = (n, loaded, installed) => TR.revive(p.root, p.team, { start: true, env: { DELIVERY_HOST: 'pc' }, now: iso(Date.parse(T0) + n * 20 * 60e3), bd: store(BUSY), live, prs: [], alive: () => false, configDir: p.config, installed, loadedVersion: (dir) => (dir === COS_DIR(p) ? loaded : installed), unitOf: () => ownUnit(), restartUnit: (u) => units.push(u), relist: () => live, versionProblem: () => null }).lines.join('\n');
  for (let n = 1; n <= 10; n++) assert.match(pass(n, `0.44.${n - 1}`, `0.44.${n}`), new RegExp(`^Restarted: chief-of-staff on 0\\.44\\.${n}:`, 'm'), `release ${n}`);
  assert.equal(units.length, 10);
  // the newest one did not take: the session still runs the version before it, so that restart counts and holds the hour
  assert.match(pass(11, '0.44.9', '0.44.10'), /held: started .*\(one start an hour\)/);
  assert.equal(units.length, 10);
  // a role that is down has its proven moves left out as well: only the last restart, unproven, counts
  const down = TR.main(['check'], { cwd: p.root, env: { DELIVERY_HOST: 'pc' }, now: iso(Date.parse(T0) + 5 * H), bd: store(BUSY), live: [live[1]], prs: [], alive: () => false, configDir: p.config, who: { root: p.root, team: p.team, roleId: null } });
  assert.doesNotMatch(down.out, /started \d+ times in the last day/);
});

test('a loop is still stopped: restarts on one version, ones that went down, and ones nothing shows took effect all count toward the day\'s six', () => {
  const day = (rowsOf, loaded = '0.43.55') => {
    const { p, live } = staleTeam();
    for (let i = 0; i < 6; i++) for (const r of rowsOf(i, iso(Date.parse(T0) - (20 - i * 3) * H))) R.record(p.root, { instance: 'chief-of-staff', ...r });
    const units = [];
    const out = TR.revive(p.root, p.team, { start: true, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live, prs: [], alive: () => false, configDir: p.config, installed: '0.43.74', loadedVersion: (dir) => (dir === COS_DIR(p) ? loaded : '0.43.74'), unitOf: () => ownUnit(), restartUnit: (u) => units.push(u), relist: () => live, versionProblem: () => null }).lines.join('\n');
    return { units, out };
  };
  const capped = (d) => { assert.deepEqual(d.units, [], d.out); assert.match(d.out, /^Stale: chief-of-staff .*held: started the most times a day allows/m); };
  // the same version again and again (the owner's forced restart, or a session that came back older)
  capped(day((i, at) => [{ type: 'restart', at, from: '0.43.55', to: '0.43.55' }]));
  capped(day((i, at) => [{ type: 'restart', at, from: '0.43.55', to: '0.43.50' }, { type: 'restart', at, from: '0.43.50', to: '0.43.55' }]));
  // each onto a new version, and each down within the settle
  capped(day((i, at) => [{ type: 'restart', at, from: `0.43.${10 + i}`, to: `0.43.${11 + i}` }, { type: 'failed', at, start_at: at }], '0.43.16'));
  // each onto a new version, and the session was never seen on any of them
  capped(day((i, at) => [{ type: 'restart', at, from: '0.43.55', to: `0.43.${60 + i}` }]));
  // the same six, each seen to take effect: not held
  const ok = day((i, at) => [{ type: 'restart', at, from: `0.43.${10 + i}`, to: `0.43.${11 + i}` }], '0.43.16');
  assert.deepEqual(ok.units, [OWN_UNIT], ok.out);
});

// Owner order, 2026-12-23: the Chief of Staff starts one named role, whose first start has no work in flight yet.
test('start --only starts the one role named, with no work in flight, and touches no other: not a missing one, not a stale one', () => {
  const p = project({ roles: [{ id: 'chief-of-staff', host: 'pc' }, { id: 'builder', host: 'pc' }, { id: 'staffing', host: 'pc' }] });
  assert.equal(run(p, ['start'], { beads: [] }).calls.length, 0, 'the plain start still asks for work in flight');
  const dry = run(p, ['start', '--only', 'builder', '--dry-run'], { beads: [] });
  assert.deepEqual([dry.code, dry.calls.length], [0, 0]);
  assert.match(dry.out, /^Missing: builder .*would start: claude remote-control --name builder@ex /m);
  const r = run(p, ['start', '--only', 'builder'], { beads: [] });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.calls.map((c) => c.cwd), [p.dir('builder')]);
  assert.match(r.out, /^Only builder: it was named, so no work in flight is asked for; no other role is started\.$/m);
  assert.match(r.out, /^Started: builder /m);
  assert.doesNotMatch(r.out, /staffing|chief-of-staff/);
  // with work in flight too, only the one named; and the stale, idle chief is not restarted by it
  const s = staleTeam();
  const one = restartRun(s.p, ['start', '--only', 'builder'], { live: [s.live[0]] });
  assert.equal(one.stops.length, 0, one.out);
  assert.deepEqual(one.calls.map((c) => c.cwd), [s.p.dir('builder')], one.out);
  // it runs already: said, nothing started, nothing restarted, however old its plugin
  const again = restartRun(s.p, ['start', '--only', 'chief-of-staff'], { live: s.live });
  assert.deepEqual([again.code, again.calls.length, again.stops.length], [0, 0, 0]);
  assert.match(again.out, /^Already running: chief-of-staff: session Chief of Staff in \S+; nothing is started\.$/m);
});

test('start --only refuses an unknown, a retired, a host-manager and another host\'s instance with the reason, and is held by every other check: the caller, the pause, the hour, the host\'s limit, the version, an unread session list', () => {
  const p = project({ roles: [{ id: 'chief-of-staff', host: 'pc' }, { id: 'builder', host: 'pc' }, { id: 'staffing', host: 'pc', retired: true }, { id: 'tech-writer', host: 'cloud' }, { id: 'host-manager', host: 'pc' }] });
  const no = (argv, why, o = {}) => { const r = run(p, ['start', '--only', ...argv], { beads: [], ...o }); assert.deepEqual([r.code, r.calls.length], [1, 0], r.out); assert.match(r.out, why); };
  no(['nobody'], /^team-revive\.js: not started: there is no instance "nobody" in team\.json \(it names chief-of-staff, builder, tech-writer, host-manager\)\.$/);
  no(['staffing'], /not started: staffing is retired in team\.json; team-role\.js change staffing --retired false makes it active again/);
  no(['tech-writer'], /not started: tech-writer runs on host "cloud", and this is "pc"/);
  no(['host-manager'], /not started: host-manager is started by its own user unit/);
  no(['builder'], /start is the Chief of Staff's, the host manager's and the host job's/, { env: { DELIVERY_ROLE: 'staffing', DELIVERY_ROLE_ID: 'staffing' }, who: { root: p.root, team: p.team, roleId: 'staffing' } });
  no(['builder'], /not started now \(paused\)/, { pause: () => ({ paused: true }) });
  no(['builder'], /not started now \(the owner's pause could not be read\)/, { pause: () => { throw new Error('damaged'); } });
  no(['builder'], /Not known whether running: builder/, { live: null });
  const { writeInstalls } = require('./testing/installs.js');
  writeInstalls(p.config, [p.dir('builder')], '0.1.0');
  no(['builder'], /Missing: builder .*held: .*a team never runs on two versions/);
  writeInstalls(p.config, ['chief-of-staff', 'builder'].map(p.dir), '0.65.19');
  assert.equal(run(p, ['start', '--only', 'builder'], { beads: [] }).calls.length, 1, 'the folder on the team\'s version: started');
  no(['builder'], /held: started .*\(one start an hour\)/);
  const HC = require('./lib/host-capacity.js');
  const check = HC.check;
  HC.check = () => ({ ok: false, count: 9, cap: 9, from: 'a test', line: 'the host is at its limit' });
  try { no(['chief-of-staff'], /Missing: chief-of-staff .*held: the host is at its limit/); } finally { HC.check = check; }
  for (const argv of [['check', '--only', 'builder'], ['start', '--only'], ['start', '--only', '--dry-run']]) assert.equal(run(p, argv).code, 2, argv.join(' '));
});

// A role ends its turn with its test run going in the background and is told when the run ends, so its session is
// idle meanwhile. A restart for an update cut such a run off and left the role's deliberate test error in its source.
const { transcriptAt } = require('./testing/transcript-at.js');
const NOW0 = Date.parse(T0);
const MIN = 60e3;
const background = (at, id, input = {}, name = 'Bash') => [
  { type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', id: `t-${id}`, name, input: { command: 'npm test', run_in_background: true, ...input } }] } },
  { type: 'user', timestamp: iso(at), toolUseResult: name === 'Agent' ? { status: 'async_launched', agentId: id } : { backgroundTaskId: id }, message: { content: [{ type: 'tool_result', tool_use_id: `t-${id}` }] } }];
const told = (at, text) => ({ type: 'user', timestamp: iso(at), message: { content: `<task-notification>\n${text}\n</task-notification>` } });
// an idle chief on an older plugin, whose update was installed at `installed`, with these transcript rows
function withRun(rows, { installed = NOW0 - 10 * MIN, startedAt } = {}) {
  const { p, live } = staleTeam();
  const f = path.join(p.config, 'plugins', 'installed_plugins.json');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replaceAll('2026-01-01T00:00:00.000Z', iso(installed)));
  const cos = live.find((s) => s.cwd === COS_DIR(p));
  if (startedAt) cos.startedAt = startedAt;
  if (rows) transcriptAt(p.config, COS_DIR(p), cos.sessionId, NOW0 - 5 * MIN, { rows });
  return { p, live, cos };
}
const waits = (rows, opts) => { const { p, live } = withRun(rows, opts); const r = restartRun(p, ['start'], { live }); return { ...r, p, live, row: R.ledger(p.root).find((x) => x.type === 'restart') }; };

test('a restart for an update waits while the idle session has a run going in the background, says for what and until when, and never past two hours from the install', () => {
  const a = waits(background(NOW0 - 5 * MIN, 'b1', { description: 'Run the suite' }));
  assert.deepEqual(a.stops, [], a.out);
  assert.match(a.out, /Stale: chief-of-staff .*held: it is idle, and it left this going in the background: Run the suite \(since 2026-11-04 08:55 UTC\); it is restarted when that ends, or at the first pass after 2026-11-04 10:50 UTC\./);
  // the bound has passed: restarted, and the row names what was cut off
  const b = waits(background(NOW0 - 5 * MIN, 'b1', { description: 'Run the suite' }), { installed: NOW0 - 2 * H });
  assert.deepEqual(b.stops, [[5000, 5100]], b.out);
  assert.deepEqual(b.row.cut, ['Run the suite']);
  assert.match(b.out, /Restarted: chief-of-staff .*cut off in the background: Run the suite/);
  // it began between the pass's two reads
  const c = withRun([{}]);
  const r = restartRun(c.p, ['start'], { live: c.live, relist: () => { transcriptAt(c.p.config, COS_DIR(c.p), c.cos.sessionId, NOW0, { rows: background(NOW0, 'b2') }); return c.live; } });
  assert.deepEqual(r.stops, [], r.out);
  assert.match(r.out, /not restarted: it is idle, and it left this going in the background: npm test/);
});

test('what holds a restart: a run or an agent still going, not one that ended, was stopped, is past its own limit, died with an earlier process, or only waits', () => {
  const at = NOW0 - 5 * MIN;
  const held = (rows, opts) => waits(rows, opts).stops.length === 0;
  const run = background(at, 'b1');
  assert.equal(held(run), true);
  assert.equal(held(background(at, 'a1', { command: undefined, description: 'Review it' }, 'Agent')), true);
  assert.equal(held([...run, told(at, '<task-id>b1</task-id>\n<tool-use-id>t-b1</tool-use-id>\n<status>completed</status>')]), false);
  assert.equal(held([...run, told(at, '<task-id>b1</task-id>\n<status>killed</status>')]), false);
  // Claude Code's own words after a restart name neither tag
  assert.equal(held([...run, told(at, '<status>stopped</status>\n<summary>The container running this session was restarted before background work reported back: "npm test" (task b1).</summary>')]), false);
  assert.equal(held([...run, { type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', id: 's1', name: 'TaskStop', input: { task_id: 'b1' } }] } }]), false);
  assert.equal(held(background(at, 'b1', { timeout: 2 * MIN })), false);
  // moved there when its time ran out, or for a message: it goes on past the limit it was given
  for (const how of [{ timedOutAfterMs: 2 * MIN }, { backgroundedToDeliverMessage: true }]) {
    const [use, result] = background(at, 'b1', { timeout: 2 * MIN, run_in_background: undefined });
    assert.equal(held([use, { ...result, toolUseResult: { ...result.toolUseResult, ...how } }]), true);
  }
  // an agent that ended and was written to again goes on; its next end counts
  const end = told(at, '<task-id>a1</task-id>\n<status>completed</status>');
  const more = [{ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', id: 'm1', name: 'SendMessage', input: { to: 'a1', summary: 'Review the new head' } }] } },
    { type: 'user', timestamp: iso(at), toolUseResult: { success: true, resumedAgentId: 'a1' }, message: { content: [{ type: 'tool_result', tool_use_id: 'm1' }] } }];
  const agent = background(at, 'a1', { command: undefined, description: 'Review it' }, 'Agent');
  assert.equal(held([...agent, end]), false);
  assert.equal(held([...agent, end, ...more]), true);
  assert.equal(held([...agent, end, ...more, end]), false);
  assert.equal(held(run, { startedAt: NOW0 - MIN }), false);
  assert.equal(held(background(at, 'b1', { command: 'node scripts/watch.js until merged --max 1h' })), false, 'a wait loses nothing');
  // it began far before the end of a long transcript
  const long = Array.from({ length: 1200 }, () => ({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'text', text: 'x'.repeat(1000) }] } }));
  assert.equal(held([...run, ...long]), true);
});

test('updates one after another do not move the bound on, the owner\'s restart does not wait, and a transcript that is not there is said', () => {
  const a = waits(background(NOW0 - 5 * MIN, 'b1'));
  const w = R.ledger(a.p.root).filter((x) => x.type === 'restart-waits');
  assert.deepEqual(w.map((x) => [x.instance, x.until]), [['chief-of-staff', iso(NOW0 + 110 * MIN)]]);
  // a newer update ninety minutes on; the bound stays the first one's
  const f = path.join(a.p.config, 'plugins', 'installed_plugins.json');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replaceAll(iso(NOW0 - 10 * MIN), iso(NOW0 + 90 * MIN)));
  const later = (t) => TR.revive(a.p.root, a.p.team, { start: true, env: { DELIVERY_HOST: 'pc' }, now: iso(t), bd: store(BUSY), live: a.live, prs: [], alive: () => false, configDir: a.p.config, installed: '0.43.74', server: RC_OF_CHIEF, stop: () => true, spawn: () => 4001, sdFetch: fakeDirectory().fetch });
  transcriptAt(a.p.config, COS_DIR(a.p), 'sess-chief-of-staff', NOW0, { rows: background(NOW0 + 90 * MIN, 'b2') });
  assert.match(later(NOW0 + 100 * MIN).lines.join('\n'), /or at the first pass after 2026-11-04 10:50 UTC/);
  assert.equal(R.ledger(a.p.root).filter((x) => x.type === 'restart-waits').length, 1, 'said once in the ledger');
  assert.match(later(NOW0 + 111 * MIN).lines.join('\n'), /Restarted: chief-of-staff/);
  // the owner asked
  const o = withRun(background(NOW0 - 5 * MIN, 'b1'));
  const r = TR.revive(o.p.root, o.p.team, { start: true, force: ['chief-of-staff'], env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live: o.live, prs: [], alive: () => false, configDir: o.p.config, installed: '0.43.74', server: RC_OF_CHIEF, stop: () => true, spawn: () => 4001, sdFetch: fakeDirectory().fetch });
  assert.match(r.lines.join('\n'), /Restarted: chief-of-staff .*cut off in the background: npm test/);
  // so is a role that holds no work, in a restart the owner asked for; a caller that does not say so waits
  const all = (more) => { const w = withRun(background(NOW0 - 5 * MIN, 'b1')); return TR.revive(w.p.root, w.p.team, { start: true, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store([]), live: w.live, prs: [], alive: () => false, configDir: w.p.config, installed: '0.43.74', server: RC_OF_CHIEF, stop: () => true, spawn: () => 4001, sdFetch: fakeDirectory().fetch, ...more }).lines.join('\n'); };
  assert.match(all({ asked: true }), /Restarted: chief-of-staff .*cut off in the background: npm test/);
  assert.match(all({}), /held: it is idle, and it left this going/);
  // a restart whose new server does not start says in its row what it cut off
  const d = withRun(background(NOW0 - 5 * MIN, 'b1'), { installed: NOW0 - 3 * H });
  restartRun(d.p, ['start'], { live: d.live, spawnThrows: 'ENOENT' });
  assert.deepEqual(R.ledger(d.p.root).find((x) => x.type === 'restart-failed').cut, ['npm test']);
  const u = withRun(background(NOW0 - 5 * MIN, 'b1'), { installed: NOW0 - 3 * H });
  TR.revive(u.p.root, u.p.team, { start: true, env: { DELIVERY_HOST: 'pc' }, now: T0, bd: store(BUSY), live: u.live, prs: [], alive: () => false, configDir: u.p.config, installed: '0.43.74', unitOf: () => ({ unit: 'r.service', written: true, hand: [], own: ['r.service'] }), restartUnit: () => { throw new Error('timed out'); } });
  assert.deepEqual(R.ledger(u.p.root).find((x) => x.type === 'restart-failed').cut, ['npm test']);
  // nothing to read: restarted, and said
  const n = waits(null);
  assert.equal(n.stops.length, 1, n.out);
  assert.match(n.out, /^Not known: whether chief-of-staff had a run going in the background when it was restarted \(its transcript was not found\)\.$/m);
  // its folder is there and holds nothing of it: it has had no turn, so nothing to say
  const z = withRun(null);
  transcriptAt(z.p.config, COS_DIR(z.p), 'an-older-one', NOW0 - 9 * H);
  const fresh = restartRun(z.p, ['start'], { live: z.live });
  assert.equal(fresh.stops.length, 1, fresh.out);
  assert.doesNotMatch(fresh.out, /Not known/);
});

test('whether a reattached session joined is read from what it wrote, not from the roster, and a link is dropped on evidence only', () => {
  const p = project({ roles: [{ id: 'builder', host: 'pc' }] });
  register(p, 'builder', { remote_session_id: 'session_x' });
  const at = (min) => NOW0 + min * MIN;
  const go = (min) => run(p, ['start'], { now: iso(at(min)) });
  assert.deepEqual(go(0).calls[0].args.slice(3, 5), ['--session-id', 'session_x']);
  const wrote = (min, rows) => transcriptAt(p.config, p.dir('builder'), 'sess-builder', at(min), { rows });
  // it joined, worked and ended, and no role registers any more: started again at once, and the line is true
  wrote(5, [{ type: 'assistant', entrypoint: 'remote-control' }]);
  const b = go(10);
  assert.equal(b.calls.length, 1, b.out);
  assert.match(b.out, /its reattach to session_x ran and ended/);
  // a start that left no trace: not known, so the link is kept once more and that is said
  const q = project({ roles: [{ id: 'builder', host: 'pc' }] });
  register(q, 'builder', { remote_session_id: 'session_y' });
  const again = (min) => run(q, ['start'], { now: iso(at(min)) });
  transcriptAt(q.config, q.dir('builder'), 'sess-builder', at(-9), { rows: [{ type: 'assistant', entrypoint: 'remote-control' }] });
  again(0);
  // a wake of the role in between is another session, and says nothing about the link
  transcriptAt(q.config, q.dir('builder'), 'a-wake', at(5), { rows: [{ type: 'assistant', entrypoint: 'sdk-cli' }] });
  const second = again(61);
  assert.deepEqual(second.calls[0].args.slice(3, 5), ['--session-id', 'session_y'], second.out);
  assert.match(second.out, /whether its last reattach to it joined is not known, so the link is kept/);
  // twice with nothing written is evidence
  const third = again(122);
  assert.deepEqual(third.calls[0].args.slice(3, 5), ['--spawn', 'same-dir'], third.out);
  assert.match(third.out, /its reattach to session_y never joined/);
});

test('a wake that wrote last hides no join: the newest transcript that is not a wake\'s is read, and where none can be, the link is kept', () => {
  const at = (min) => NOW0 + min * MIN;
  const row = (min, entrypoint) => ({ type: 'assistant', timestamp: iso(at(min)), entrypoint });
  // files: { id: [minute, rows] } written after a second reattach in a row; the third start's arguments
  const third = (files) => {
    const p = project({ roles: [{ id: 'builder', host: 'pc' }] });
    register(p, 'builder', { remote_session_id: 'session_z' });
    for (const m of [0, 61]) R.record(p.root, { type: 'start', at: iso(at(m)), instance: 'builder', pid: 1, session_id: 'session_z' });
    for (const [id, [m, rows]] of Object.entries(files)) transcriptAt(p.config, p.dir('builder'), id, at(m), { rows });
    return run(p, ['start'], { now: iso(at(130)) }).out;
  };
  const wake = [70, [row(70, 'sdk-cli')]];
  assert.match(third({ own: [65, [row(65, 'remote-control')]], wake }), /its reattach to session_z ran and ended/, 'joined, wrote, then a wake');
  assert.match(third({ own: [-9, [row(-9, 'remote-control')]], wake }), /never joined/, 'it wrote nothing since, and that can be read');
  assert.match(third({ own: [70, [row(65, 'remote-control'), row(70, 'sdk-cli')]] }), /ran and ended/, 'a wake resumed the same transcript');
  // a wake resumed an older transcript of the role, which is now the newest: the real one still counts
  assert.match(third({ own: [65, [row(65, 'remote-control')]], older: [70, [row(-90, 'remote-control'), row(70, 'sdk-cli')]] }), /ran and ended/);
  const kept = /whether its last reattach to it joined is not known, so the link is kept/;
  assert.match(third({ own: [70, [row(-9, 'remote-control'), row(70, 'sdk-cli')]] }), kept, 'a join with no turn is hidden by it');
  assert.match(third({ wake }), kept, 'only a wake wrote');
});

test('a restart onto a version that did not take is seen without the roster', () => {
  const { p, live } = withRun([{}], { installed: NOW0 - 3 * H });
  register(p, 'chief-of-staff', { plugin_version: '0.43.55', now: iso(NOW0 - 9 * H) });
  R.record(p.root, { type: 'restart', at: iso(NOW0 - 2 * H), instance: 'chief-of-staff', pid: 1, session_id: 'session_cos', from: '0.43.55', to: '0.43.74' });
  const r = restartRun(p, ['start'], { live });
  assert.deepEqual(r.stops, [], r.out);
  assert.match(r.out, /it still runs 0\.43\.55; not tried again/);
});

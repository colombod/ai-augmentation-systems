// scripts/session-callers.test.js — 0.65.24: the scripts that take the caller's role through lib/gate-context.js
// whoAmI read it from the session above the command (lib/session-identity.js), never from the command's directory
// or role variables. The break form of each: `cd <another role's folder> && DELIVERY_ROLE=<that instance> node
// <script>` from a builder's session, every role variable blank, and a session in no role folder claiming a role.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const SI = require('./lib/session-identity.js');
const GC = require('./lib/gate-context.js');
const { seatedTeam } = require('./testing/seated-team.js');
const { inSession, hostedSession, noSession, tree, claude } = require('./testing/fake-procs.js');

const COS = 'chief-of-staff';
const DM = 'delivery-lead';
const NO_FRESH = { DELIVERY_NO_FRESH_ROOT: '1' };
const claimsOf = (t, instance) => ({ ...NO_FRESH, DELIVERY_ROLE: instance, DELIVERY_ROLE_ID: instance.replace(/-\d+$/, ''), DELIVERY_ROLE_DIR: t.dir(instance), DELIVERY_PROJECT_ROOT: t.root });
const BLANK = { ...NO_FRESH, DELIVERY_ROLE: '', DELIVERY_ROLE_ID: '', DELIVERY_ROLE_DIR: '', DELIVERY_PROJECT_ROOT: '' };
// a Claude Code session in a folder that is no role folder
const plainSession = (cmdCwd) => tree([{ comm: 'node', cwd: cmdCwd }, { comm: 'bash', cwd: cmdCwd }, claude(fs.mkdtempSync(path.join(os.tmpdir(), 'plain-')))]);
// the processes above, set for the code under test that reads them itself (goal.js, owner-queue.js main)
function asProcs(procs, fn) {
  SI.useProcsForTests(procs);
  try { return fn(); } finally { SI.useProcsForTests(noSession()); }
}
// runs fn with `dir` as the current directory
function from(dir, fn) {
  const back = process.cwd();
  process.chdir(dir);
  try { return fn(); } finally { process.chdir(back); }
}

test('whoAmI: a builder\'s session is the builder\'s in another role\'s folder with its variables, and with every role variable blank', () => {
  const t = seatedTeam('example');
  const cos = t.dir(COS);
  const builder = t.dir('builder-1');
  for (const env of [claimsOf(t, COS), BLANK, claimsOf(t, DM)]) {
    const who = GC.whoAmI({ cwd: cos, env, procs: inSession(builder, { cmdCwd: cos }) });
    assert.deepEqual([who.roleId, who.instance, who.roleDir, who.root], ['builder', 'builder-1', builder, t.root], JSON.stringify(env));
  }
  // the Chief of Staff's own session, with every role variable on its command blank, from anywhere
  const own = GC.whoAmI({ cwd: os.tmpdir(), env: BLANK, procs: inSession(cos, { cmdCwd: os.tmpdir() }) });
  assert.deepEqual([own.roleId, own.instance, own.root], [COS, COS, t.root]);
  // the actor is the session's own (the BEADS_ACTOR it was started with, else its marker's), never the command's
  const actor = GC.whoAmI({ cwd: cos, env: { ...BLANK, BEADS_ACTOR: 'dev@pc/chief-of-staff' }, procs: inSession(builder, { env: { BEADS_ACTOR: 'dev@pc/builder-1' } }) });
  assert.equal(actor.actor, 'dev@pc/builder-1');
  assert.equal(GC.whoAmI({ cwd: cos, env: { ...BLANK, BEADS_ACTOR: 'x' }, procs: inSession(builder) }).actor, 'dev@pc/builder-1', 'the marker\'s');
});

test('whoAmI: no role session above is outside, whatever role the command names; unclear or unread while it names one is refused', () => {
  const t = seatedTeam('example');
  const cos = t.dir(COS);
  // a session in no role folder, and no session at all, claiming the Chief of Staff: outside (no role)
  for (const procs of [plainSession(cos), noSession()]) {
    const who = GC.whoAmI({ cwd: cos, env: claimsOf(t, COS), procs });
    assert.deepEqual([who.roleId, who.instance, who.roleDir], [null, null, null]);
    assert.equal(who.root, t.root, 'the project its directory is in, as before');
  }
  // a sandbox of the caller's making while the command names a role: refused, with the reason
  const sandbox = tree([{ comm: 'node', cwd: cos }, { comm: 'bash', cwd: cos }, { comm: 'bwrap' }], { sandbox: true });
  assert.throws(() => GC.whoAmI({ cwd: cos, env: BLANK, procs: sandbox }), (err) => err.code === GC.IDENTITY_REFUSED && /is a role directory, and whether a role session runs this command cannot be read/.test(err.message));
  assert.throws(() => GC.whoAmI({ cwd: os.tmpdir(), env: claimsOf(t, COS), procs: sandbox }), (err) => err.code === GC.IDENTITY_REFUSED && /DELIVERY_ROLE is set/.test(err.message));
  // nothing names a role there: outside
  assert.equal(GC.whoAmI({ cwd: os.tmpdir(), env: NO_FRESH, procs: sandbox }).roleId, null);
  // a session started by a builder's session in the Chief of Staff's folder: two folders, refused
  const nested = tree([{ comm: 'node', cwd: cos }, { comm: 'bash', cwd: cos }, claude(cos), { comm: 'bash', cwd: t.dir('builder-1') }, claude(t.dir('builder-1'))]);
  assert.throws(() => GC.whoAmI({ cwd: cos, env: claimsOf(t, COS), procs: nested }), (err) => err.code === GC.IDENTITY_REFUSED && /more than one role folder/.test(err.message));
  // a role dropped by its command (verify-run.js's check steps) acts for no role
  assert.throws(() => GC.whoAmI({ cwd: cos, env: { ...NO_FRESH, DELIVERY_ROLE_DROPPED: '1' }, procs: inSession(cos) }), (err) => err.code === GC.IDENTITY_REFUSED && /role dropped/.test(err.message));
});

test('a session in no role folder started with a role\'s variables is not that role in whoAmI: hosted by Claude Code\'s background service it is a plain session, with nothing hosting it it is refused', () => {
  const t = seatedTeam('example');
  const cos = t.dir(COS);
  const vars = { DELIVERY_ROLE: COS, DELIVERY_ROLE_ID: COS, DELIVERY_ROLE_DIR: cos, BEADS_ACTOR: 'dev@pc/chief-of-staff' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-'));
  // the background service was first started from the Chief of Staff's session, inside its unit: a session it
  // hosts in another folder was the Chief of Staff to every script (0.65.22 and 0.65.23). It is outside any role.
  for (const unit of [null, 'delivery-role-chief-of-staff-0a1b2c3d.service']) {
    const who = GC.whoAmI({ cwd: dir, env: { ...NO_FRESH, ...vars }, procs: hostedSession(dir, { env: vars, unit }) });
    assert.deepEqual([who.roleId, who.instance, who.roleDir], [null, null, null], String(unit));
  }
  // hosted in a role folder it is that folder's role, and writes under that folder's actor, not the service's
  const b = GC.whoAmI({ cwd: dir, env: { ...NO_FRESH, ...vars }, procs: hostedSession(t.dir('builder-1'), { env: vars, unit: 'delivery-role-chief-of-staff-0a1b2c3d.service' }) });
  assert.deepEqual([b.roleId, b.instance, b.actor], ['builder', 'builder-1', 'dev@pc/builder-1']);
  // a session nothing hosts, started with those variables from a role session's command: refused, not that role
  const bg = tree([{ comm: 'node', cwd: os.tmpdir() }, { comm: 'bash', cwd: os.tmpdir() }, claude(dir, { DELIVERY_ROLE: COS, DELIVERY_ROLE_DIR: cos })]);
  for (const env of [BLANK, claimsOf(t, 'builder-1')]) assert.throws(() => GC.whoAmI({ cwd: os.tmpdir(), env, procs: bg }), (err) => err.code === GC.IDENTITY_REFUSED && /was started with a role's variables .* The variables never give a role/.test(err.message));
});

test('owner-queue.js: a builder\'s session posing as the Chief of Staff, or a plain session, is refused the queue', () => {
  const t = seatedTeam('example');
  const cos = t.dir(COS);
  const OQ = require('./owner-queue.js');
  const add = ['add', '--kind', 'account', '--what', 'Sign in to the store', '--where', 'store', '--steps', 'open the store; sign in'];
  for (const [what, procs, env] of [
    ['a builder\'s session, in the Chief of Staff\'s folder with its variables', inSession(t.dir('builder-1'), { cmdCwd: cos }), claimsOf(t, COS)],
    ['a builder\'s session with every role variable blank', inSession(t.dir('builder-1'), { cmdCwd: cos }), BLANK],
    ['a session in no role folder, in the Chief of Staff\'s folder with its variables', plainSession(cos), claimsOf(t, COS)],
  ]) {
    for (const argv of [add, ['done', 'oq-1']]) {
      const r = asProcs(procs, () => OQ.main(argv, { cwd: cos, env, questionExists: () => true }));
      assert.equal(r.code, 1, `${what}: ${r.out}`);
      assert.match(r.out, /the Chief of Staff keeps the owner queue/, what);
    }
  }
  assert.equal(fs.existsSync(path.join(t.root, '.delivery', 'owner-queue.ndjson')), false, 'nothing queued');
});

test('goal.js: a trigger pause is the Delivery Manager\'s session\'s, not a command that names it', () => {
  const t = seatedTeam('example');
  const dm = t.dir(DM);
  const goal = require('./goal.js');
  const argv = ['pause', '--trigger', 'andon:ev-ex-1-1'];
  const bd = { show: () => null };
  for (const [what, procs, env] of [
    ['a builder\'s session in the Delivery Manager\'s folder with its variables', inSession(t.dir('builder-1'), { cmdCwd: dm }), claimsOf(t, DM)],
    ['a session in no role folder with them', plainSession(dm), claimsOf(t, DM)],
  ]) {
    const r = asProcs(procs, () => goal.main(argv, { cwd: dm, env, bd }));
    assert.equal(r.code, 1, `${what}: ${r.out}`);
    assert.match(r.out, /a trigger pause is the Delivery Manager's/, what);
  }
  // the Delivery Manager's own session, every role variable blank: past the role check (to the bead read)
  const own = asProcs(inSession(dm, { cmdCwd: os.tmpdir() }), () => goal.main(argv, { cwd: os.tmpdir(), env: BLANK, bd }));
  assert.match(own.out, /bead ex-1 cannot be read/);
});

test('the gate writers: evidence.js and merge-gate.js judge the session above, so a builder posing as the Delivery Manager writes no gate record', () => {
  const t = seatedTeam('example');
  const dm = t.dir(DM);
  const builder = t.dir('builder-1');
  const evidence = require('./evidence.js');
  const r = asProcs(inSession(builder, { cmdCwd: dm }), () => evidence.main(['state', 'ex-1', 'deployed', '--sha', 'a'.repeat(40)], { cwd: dm, env: claimsOf(t, DM), bd: { show: () => ({ id: 'ex-1', metadata: {} }) } }));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Delivery Manager's to do \(this session is builder\)/);
});

// Eighth finding of the review of 0.65.24: the two scripts that did not catch a refused identity ended with a stack
// trace. watch.js only reads, so it reads on as from outside any role session; surface.js says it in one line.
test('watch.js and surface.js where which session runs them cannot be established: the read goes on, the check is refused in one line', () => {
  const t = seatedTeam('example');
  const cos = t.dir(COS);
  // a session started inside another, in another role's folder: the role is not clear
  const nested = tree([{ comm: 'node', cwd: cos }, { comm: 'bash', cwd: cos }, claude(cos), { comm: 'bash', cwd: t.dir('builder-1') }, claude(t.dir('builder-1'))]);
  const sandbox = tree([{ comm: 'node', cwd: cos }, { comm: 'bash', cwd: cos }, { comm: 'bwrap' }], { sandbox: true });
  for (const [n, procs] of [['7', nested], ['8', sandbox]]) {
    assert.throws(() => GC.whoAmI({ cwd: cos, env: NO_FRESH, procs }), (err) => err.code === GC.IDENTITY_REFUSED);
    const reads = [];
    const w = require('./watch.js').main(['gh', 'pr', 'view', n, '--json', 'state'], { cwd: cos, env: NO_FRESH, procs, run: (args) => { reads.push(args); return { code: 0, out: '{"state":"OPEN"}' }; } });
    assert.deepEqual([w.code, w.out], [0, '{"state":"OPEN"}']);
    assert.equal(reads.length, 1);
    const s = require('./surface.js').main(['check', 'recipes', '--project', t.root], { cwd: cos, env: NO_FRESH, procs });
    assert.equal(s.code, 2);
    assert.match(s.out, /^surface\.js: which role session runs this command cannot be established, so nothing that needs a role is done: /);
    assert.equal(s.out.split('\n').length, 1);
  }
  // with no session above, both run as before
  assert.equal(require('./surface.js').main(['check', 'recipes', '--project', t.root], { cwd: os.tmpdir(), env: NO_FRESH, procs: noSession() }).code, 1);
});

// Fifth finding of the review of 0.65.24: with nothing naming a role, a command inside a sandbox any session can make
// around it (bwrap --unshare-pid, unshare) read as a run from outside any session, and every script that lets such a
// run write did: only watchdog.js install and upgrade-teams.js refused it. The same for a session hosted by Claude
// Code's background service inside a role session's unit, which that role session can ask for.
test('what only a run from outside any session may write is refused where "outside" is not established: a sandbox any session can make, a session hosted inside a role session\'s unit', async () => {
  const t = seatedTeam('example', { hostManager: true });
  const PR = require('./prepare-role.js');
  const PL = require('./plugin-local.js');
  const HMS = require('./host-manager.js');
  const TR = require('./team-revive.js');
  const WDS = require('./watchdog.js');
  const START = require('./start.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-'));
  const never = () => { throw new Error('must not run'); };
  const sandbox = tree([{ comm: 'node', cwd: tmp }, { comm: 'bash', cwd: tmp }, { comm: 'bwrap' }], { sandbox: true });
  const userNs = tree([{ comm: 'node', cwd: tmp }, { comm: 'bash', cwd: tmp }], { selfMade: true });
  const hosted = hostedSession(tmp, { unit: 'delivery-role-chief-of-staff-0a1b2c3d.service' });
  // Each is refused whatever the command's own variables say (second review of 0.65.24: the caller checks of
  // host-manager.js and team-revive.js took the role from DELIVERY_ROLE_ID wherever the identity was neither a role
  // nor unclear, and this test gave every caller an empty environment). The variables below are the ones a
  // command really has there: none; the Chief of Staff's, which every session the background service hosts
  // inherits from the role session that first started the service; the host manager's, set on the command.
  const cosVars = claimsOf(t, COS);
  const hmVars = claimsOf(t, 'host-manager');
  const hostedIn = (env) => hostedSession(tmp, { unit: 'delivery-role-chief-of-staff-0a1b2c3d.service', ...(Object.keys(env).length ? { env } : {}) });
  for (const [what, procsOf, why] of [['a sandbox', () => sandbox, /this sandbox is one any session can make around a command, so it is not taken as a run from outside any role session/], ['a user namespace', () => userNs, /this sandbox is one any session can make/], ['a hosted session in a role unit', hostedIn, /hosted by Claude Code's background service, which runs inside delivery-role-chief-of-staff-0a1b2c3d\.service/]]) {
    for (const [vars, env] of [['no role variable', {}], ['the Chief of Staff\'s variables', cosVars], ['DELIVERY_ROLE_ID=host-manager', { DELIVERY_ROLE_ID: 'host-manager' }], ['the host manager\'s variables', hmVars]]) {
      const at = `${what}, ${vars}`;
      // the session processes carry the variables too where the service hands them on
      const procs = procsOf(what === 'a hosted session in a role unit' && env.DELIVERY_ROLE_DIR ? env : {});
      // the message names the sandbox or the hosting; with a role variable in a sandbox it names the variable first
      const said = Object.keys(env).length && what !== 'a hosted session in a role unit' ? /is set, and whether a role session runs this command cannot be read|this sandbox is one any session can make/ : why;
      assert.match(PR.callerOf({ procs, cwd: tmp, env }).refused, said, at);
      // prepareRole judges the directory it runs in, and this suite may run in a checkout inside a role folder, where
      // the refusal names that folder first: it is asked from the folder the other callers here are given
      assert.throws(() => from(tmp, () => PR.prepareRole({ projectRoot: t.root, instance: 'builder-1', pluginRoot: path.join(__dirname, '..'), user: 'dev', procs, env })), said, at);
      assert.match(PL.sessionEnv(env, tmp, { procs }).refused, said, at);
      const lines = [];
      assert.equal(PL.main(['install', '--dir', tmp], { env, cwd: tmp, procs, run: never, err: (l) => lines.push(l), out: () => {} }), 2, at);
      assert.match(lines.join('\n'), said, at);
      // who, as host-manager.js main reads it before its check
      let me;
      try { me = GC.whoAmI({ cwd: tmp, env: { ...NO_FRESH, ...env }, procs }); } catch (err) { me = {}; }
      for (const who of [{ roleId: null }, me]) {
        for (const cmd of ['install', 'install-role', 'install-front-door', 'restart', 'tick', 'run-session']) assert.match(HMS.refusal(cmd, tmp, env, who, undefined, { procs }), why, `${at}: host-manager.js ${cmd}`);
        for (const instance of [COS, 'host-manager']) assert.match(HMS.refusal('run-session', tmp, env, who, instance, { procs, project: t.root }), why, `${at}: host-manager.js run-session ${instance}`);
        assert.match(TR.refusal(tmp, env, { roleId: null, ...who }, { procs }), why, `${at}: team-revive.js start`);
      }
      assert.match(WDS.roleContext(tmp, env, { procs, writes: true }), why, at);
      for (const args of [['uninstall', '--project', t.root], ['install', '--apply', '--project', t.root]]) {
        const r = WDS.main(args, { cwd: tmp, env, procs, home: tmp, exec: never, spawn: never, revive: never });
        assert.equal(r.code, 1, `${at}: watchdog.js ${args[0]}: ${r.out}`);
        assert.match(r.out, said, `${at}: watchdog.js ${args[0]}`);
      }
      const wrote = [];
      assert.equal(await START.migrateApply({ projects: [t.root], env, cwd: tmp, procs, write: (l) => wrote.push(l) }), 2, at);
      assert.match(wrote.join(''), why, at);
    }
    // what reads, and what needs a role anyway, still gets its answer: outside, with nothing named
    const procs = procsOf({});
    assert.equal(WDS.roleContext(tmp, {}, { procs }), null, what);
    assert.equal(GC.whoAmI({ cwd: tmp, env: NO_FRESH, procs }).roleId, null, what);
    assert.equal(SI.judge(SI.identify({ procs }), tmp, {}).outside, true, what);
    assert.equal(SI.outside(SI.identify({ procs })), false, what);
  }
  // from outside any session, and from a plain session nothing hosts, each goes on as before
  for (const procs of [noSession(), plainSession(tmp)]) {
    assert.equal(PR.callerOf({ procs, cwd: tmp, env: {} }).caller, null);
    assert.equal(PL.sessionEnv({}, tmp, { procs }).refused, undefined);
    assert.equal(HMS.refusal('install', tmp, {}, { roleId: null }, undefined, { procs }), null);
    assert.equal(TR.refusal(tmp, {}, { roleId: null }, { procs }), null);
    assert.equal(WDS.roleContext(tmp, {}, { procs, writes: true }), null);
    // there the role the command's variables name is judged, as it always was, and that can only refuse: the host
    // manager's or the Chief of Staff's give no more than the same command has with none, a builder's are refused
    assert.equal(SI.outside(SI.identify({ procs })), true);
    assert.equal(HMS.refusal('restart', tmp, { DELIVERY_ROLE_ID: 'host-manager' }, { roleId: null }, undefined, { procs }), null);
    assert.equal(TR.refusal(tmp, cosVars, { roleId: null }, { procs }), null);
    assert.match(HMS.refusal('restart', tmp, claimsOf(t, 'builder-1'), { roleId: null }, undefined, { procs }), /restart is the host manager's \(DELIVERY_ROLE is set, role builder\)/);
    assert.match(TR.refusal(tmp, claimsOf(t, 'builder-1'), { roleId: null }, { procs }), /start is the Chief of Staff's, the host manager's and the host job's \(DELIVERY_ROLE is set, role builder\)/);
  }
  // a session the background service hosts where that service is in no role session's unit is a plain session
  assert.equal(PR.callerOf({ procs: hostedSession(tmp), cwd: tmp, env: {} }).caller, null);
  assert.equal(HMS.refusal('install', tmp, {}, { roleId: null }, undefined, { procs: hostedSession(tmp, { unit: 'app-claude-1234.scope' }) }), null);
});

test('host-manager.js run-session: the first process of a role session\'s unit runs for that unit\'s instance only', () => {
  const t = seatedTeam('example', { hostManager: true });
  const HMS = require('./host-manager.js');
  const calls = [];
  const deps = { execve: (file, argv) => { calls.push(argv); }, resolveBin: (b) => `/opt/bin/${b}`, live: [], now: '2026-12-21T00:00:00Z' };
  // the unit's own first process: no Claude Code session above it, in the unit the plugin wrote for that instance,
  // under this account's service manager; it is the unit's main process (5000, as the service manager names the
  // process it started). A scope has no main process.
  const manager = { comm: 'systemd', cgroup: '/user.slice/user-1000.slice/user@1000.service/init.scope' };
  const unitOf = (unit, cwd, o = {}) => tree([{ comm: 'node', cwd, started: /\.service$/.test(unit) && o.started !== false, ...(o.environ ? { environ: o.environ } : {}) }, manager], { unit, ...(o.others ? { others: o.others } : {}), ...(o.ask === false ? { ask: false } : {}) });
  const run = (instance, procs) => HMS.main(['run-session', '--project', t.root, '--instance', instance], { cwd: t.dir(instance), env: { DELIVERY_ROLE: instance, DELIVERY_HOST: 'pc', PATH: '/usr/bin' }, procs, ...deps });
  const cosUnit = 'delivery-role-chief-of-staff-0a1b2c3d.service';
  const ok = run(COS, unitOf(cosUnit, t.dir(COS)));
  assert.doesNotMatch(ok.out, /is the host manager's/, ok.out);
  const hm = run('host-manager', unitOf('delivery-host-manager.service', t.dir('host-manager')));
  assert.doesNotMatch(hm.out, /is the host manager's/, hm.out);
  // another instance in that unit, a builder's unit, a scope, a command started detached in the right unit (the
  // unit's main process is not above it), a main process that cannot be read, and a session naming the role: refused
  const elsewhere = [{ comm: 'node', started: true, unit: cosUnit }];
  for (const [what, instance, procs] of [
    ['the Chief of Staff in the host manager\'s unit', COS, unitOf('delivery-host-manager.service', t.dir(COS))],
    ['the host manager in the Chief of Staff\'s unit', 'host-manager', unitOf(cosUnit, t.dir('host-manager'))],
    ['the Chief of Staff in a builder\'s unit', COS, unitOf('delivery-role-builder-1-0a1b2c3d.service', t.dir(COS))],
    ['the Chief of Staff in its own scope', COS, unitOf('delivery-role-chief-of-staff-1797788864123.scope', t.dir(COS))],
    ['a command started detached in the Chief of Staff\'s unit', COS, unitOf(cosUnit, t.dir(COS), { started: false, others: elsewhere })],
    ['the same, with the mark it gives itself', COS, unitOf(cosUnit, t.dir(COS), { started: false, others: elsewhere, environ: { SYSTEMD_EXEC_PID: '5000' } })],
    ['the service manager cannot be asked and the command carries no mark of its start', COS, unitOf(cosUnit, t.dir(COS), { started: false, ask: false })],
    ['a builder\'s session claiming the Chief of Staff', COS, inSession(t.dir('builder-1'), { cmdCwd: t.dir(COS) })],
  ]) {
    const r = run(instance, procs);
    assert.equal(r.code, 1, `${what}: ${r.out}`);
    assert.match(r.out, /run-session is the host manager's/, what);
  }
  // Second review of 0.65.24: a service manager that cannot be asked (systemctl fails, is slow, is not there), or
  // that names no main process yet, refused the unit's own start, and the unit then restarted without end. This
  // test asserted that refusal as wanted. The start carries the mark systemd leaves on what it starts, and is let
  // through on it; its session is started.
  for (const [what, procs] of [
    ['the service manager cannot be asked', unitOf(cosUnit, t.dir(COS), { ask: false })],
    ['the service manager names no main process yet', unitOf(cosUnit, t.dir(COS), { started: false, environ: { SYSTEMD_EXEC_PID: '5000' } })],
  ]) {
    const n0 = calls.length;
    const r = run(COS, procs);
    assert.doesNotMatch(r.out, /is the host manager's/, `${what}: ${r.out}`);
    assert.equal(calls.length, n0 + 1, `${what}: its session is started: ${r.out}`);
  }
  // Sixth finding of the review of 0.65.24: a host manager instance named for its machine. Its role is the one
  // team.json gives the instance, not its name: the unit's own start was refused, and the unit restarted without end
  const n = seatedTeam('named', { hostManager: true });
  const file = path.join(n.root, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(file, 'utf8'));
  team.roles = team.roles.map((r) => (r.id === 'host-manager' ? { ...r, instances: ['host-manager-pc'] } : r));
  fs.writeFileSync(file, JSON.stringify(team, null, 2));
  const runNamed = (instance, unit, o) => HMS.main(['run-session', '--project', n.root, '--instance', instance], { cwd: n.dir(instance), env: { DELIVERY_ROLE: instance, DELIVERY_HOST: 'pc', PATH: '/usr/bin' }, procs: unitOf(unit, n.dir(instance), o), ...deps });
  const before = calls.length;
  const named = runNamed('host-manager-pc', 'delivery-host-manager.service');
  assert.doesNotMatch(named.out, /is the host manager's/, named.out);
  assert.equal(calls.length, before + 1, `its session is started: ${named.out}`);
  // the name alone gives nothing: an instance team.json does not list, another role's instance, and a command
  // started detached in that unit are still refused
  for (const [what, instance, unit, o] of [
    ['an instance team.json does not list', 'host-manager-xx', 'delivery-host-manager.service'],
    ['the Chief of Staff in the host manager\'s unit', COS, 'delivery-host-manager.service'],
    ['the named host manager in the Chief of Staff\'s unit', 'host-manager-pc', cosUnit],
    ['started detached in the host manager\'s unit', 'host-manager-pc', 'delivery-host-manager.service', { started: false, others: [{ comm: 'node', started: true, unit: 'delivery-host-manager.service' }] }],
  ]) {
    const r = runNamed(instance, unit, o);
    assert.equal(r.code, 1, `${what}: ${r.out}`);
    assert.match(r.out, /run-session is the host manager's/, what);
  }
});

test('host-manager.js: the lingering line names the account this process runs as, never USER, and hands no command to the reader', () => {
  const HMS = require('./host-manager.js');
  assert.equal(typeof HMS.lingerLine, 'function');
  const seen = [];
  const run = (cmd, args) => { seen.push([cmd, ...args].join(' ')); return 'Linger=no\n'; };
  const line = HMS.lingerLine(run, { USER: 'someone-else', LOGNAME: 'someone-else' }, { user: 'owner' });
  assert.deepEqual(seen, ['loginctl show-user owner --property=Linger']);
  assert.match(line, /^Lingering is off for owner: the host manager starts at login, not at boot\. watchdog\.js install --apply turns it on for owner/);
  assert.doesNotMatch(line, /someone-else|enable-linger/);
  assert.equal(HMS.lingerLine(() => 'Linger=yes\n', { USER: 'someone-else' }, { user: 'owner' }), null);
  // with no account given, the one this process runs as
  const own = [];
  HMS.lingerLine((cmd, args) => { own.push(args[1]); return 'Linger=yes\n'; }, { USER: 'someone-else' });
  assert.deepEqual(own, [os.userInfo().username]);
});

// 3k4.1.2.3.2: prepare-role.js once took its caller from DELIVERY_ROLE, which the command sets: unset, blank or
// naming Staffing, a role could prepare another role's folder
test('prepare-role.js: a role that is no steward stays itself whatever its command does to the role variables', () => {
  const t = seatedTeam('example');
  const PR = require('./prepare-role.js');
  const own = t.dir('spike-researcher');
  const unset = { ...NO_FRESH };
  for (const [form, env] of [['env -u', unset], ['VAR=', BLANK], ['another role', claimsOf(t, 'staffing')]]) {
    const procs = inSession(own, { cmdCwd: t.root });
    assert.equal(PR.callerOf({ procs, cwd: t.root, env }).caller.instance, 'spike-researcher', form);
    assert.throws(() => from(t.root, () => PR.prepareRole({ projectRoot: t.root, instance: 'builder-1', pluginRoot: path.join(__dirname, '..'), user: 'dev', procs, env })), /role spike-researcher may not prepare builder-1/, form);
  }
});

require('../testing/role-env.js').clearRoleEnv();
// scripts/lib/session-identity.test.js — which role session runs a command, read from the processes above it and
// never from the command's own environment or directory (third review of 0.65.22). The process trees are given in
// code (testing/fake-procs.js), the Linux reader runs on a /proc written to a scratch directory, the macOS reader
// on canned ps and lsof output.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const SI = require('./session-identity.js');
const { tree, inSession, noSession, claude } = require('../testing/fake-procs.js');
const { seatedTeam } = require('../testing/seated-team.js');

const COS = 'chief-of-staff';

test('a Claude Code process is recognised by each name it runs under, and nothing else is', () => {
  for (const p of [
    { comm: 'claude', exe: '/usr/bin/node', argv: ['claude'] },
    { comm: 'node', exe: '/usr/local/bin/claude', argv: ['node'] },
    { comm: '2.1.353', exe: '/opt/u/.local/share/claude/versions/2.1.353', argv: ['claude', 'remote-control', '--name', 'x'] },
    { comm: '2.1.353', exe: null, argv: ['claude remote-control --name chief-of-staff --spawn same-dir'] },
    { comm: 'node', exe: '/usr/bin/node', argv: ['node', '/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js', '-p'] },
    { comm: 'MainThread', exe: '/usr/bin/node', argv: ['/opt/u/.local/share/claude/versions/2.1.353', '--print'] },
    { comm: 'claude.exe', exe: 'C:\\Users\\u\\claude.exe', argv: [] },
  ]) assert.equal(SI.isSession(p), true, JSON.stringify(p));
  for (const p of [
    null,
    { comm: 'bash', exe: '/usr/bin/bash', argv: ['bash', '-c', 'claude -p hello'] },
    { comm: 'node', exe: '/usr/bin/node', argv: ['node', '/opt/delivery/scripts/watchdog.js', 'install'] },
    { comm: 'claude-wrapper', exe: '/usr/bin/claude-wrapper', argv: ['claude-wrapper'] },
    { comm: 'systemd', exe: '/usr/lib/systemd/systemd', argv: ['/usr/lib/systemd/systemd', '--user'] },
    { comm: 'node', exe: '/usr/bin/node', argv: ['node', 'x.js', 'y', '/x/claude-code/cli.js'] },
  ]) assert.equal(SI.isSession(p), false, JSON.stringify(p));
});

test('rule 1: the role is the marker in the working directory of the Claude Code process above the command, whatever is between them', () => {
  const t = seatedTeam();
  const id = SI.identify({ procs: inSession(t.dir(COS)) });
  assert.equal(id.kind, 'role');
  assert.deepEqual([id.instance, id.roleId, id.roleDir, id.projectRoot, id.via], [COS, COS, t.dir(COS), t.root, 'its working directory']);
  // the command's own directory, and the shells between, are not read: another role's folder there changes nothing
  const other = seatedTeam('garden');
  const far = SI.identify({ procs: inSession(t.dir('builder-1'), { cmdCwd: other.dir(COS), between: [{ comm: 'sh', cwd: other.dir(COS) }, { comm: 'env', cwd: '/' }] }) });
  assert.deepEqual([far.kind, far.instance, far.roleId, far.projectRoot], ['role', 'builder-1', 'builder', t.root]);
  // a session whose directory is inside its role folder is that role's (the marker is in or above it)
  fs.mkdirSync(path.join(t.dir(COS), 'project', 'docs'), { recursive: true });
  assert.equal(SI.identify({ procs: inSession(path.join(t.dir(COS), 'project', 'docs')) }).instance, COS);
  // a session under a container's own first process is still read: it is above the command
  assert.equal(SI.identify({ procs: tree([{ comm: 'node' }, { comm: 'bash' }, claude(t.dir(COS)), { comm: 'tini' }], { sandbox: true }) }).instance, COS);
  // whoOf and roleEnv give the rest of the scripts that identity
  assert.deepEqual(SI.whoOf(id), { root: t.root, team: id.team, roleId: COS, instance: COS, actor: `dev@pc/${COS}`, roleDir: t.dir(COS) });
  assert.deepEqual(SI.roleEnv({ DELIVERY_ROLE: 'builder-1', DELIVERY_ROLE_DIR: '', X: '1' }, id), { DELIVERY_ROLE: COS, DELIVERY_ROLE_ID: COS, DELIVERY_ROLE_DIR: t.dir(COS), DELIVERY_PROJECT_ROOT: t.root, X: '1' });
});

test('rules 2 and 3: a Claude Code session in no role folder is a plain session; with none above, the command is outside any session', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plain-'));
  assert.deepEqual(SI.identify({ procs: inSession(dir) }), { kind: 'plain', pid: 4998 });
  assert.deepEqual(SI.identify({ procs: noSession() }), { kind: 'none' });
  assert.deepEqual(SI.identify({ procs: noSession({ init: 'launchd' }) }), { kind: 'none' });
});

test('rule 4: where the processes above cannot be read up to the machine\'s first process, the answer is unknown and says why', () => {
  // the sealed test runner, any bubblewrap sandbox: process 1 is bwrap, what is above it cannot be seen
  const sealed = SI.identify({ procs: tree([{ comm: 'node' }, { comm: 'bash' }, { comm: 'bwrap' }], { sandbox: true }) });
  assert.equal(sealed.kind, 'unknown');
  assert.equal(sealed.selfMade, true, 'a user namespace: any session can make one around a command');
  // a user namespace with the machine's own processes in view (no process namespace): that no role session is
  // above is not concluded there, with or without a plain session above; a role session seen there is still one
  const inUserNs = { kind: 'unknown', why: 'this command runs in a user namespace of its own, where what /proc shows above it can be put there by the command, so that no role session is above it is not taken from it', selfMade: true };
  assert.deepEqual(SI.identify({ procs: tree([{ comm: 'node' }, { comm: 'bash' }], { selfMade: true }) }), inUserNs);
  assert.deepEqual(SI.identify({ procs: tree([{ comm: 'node' }, claude(os.tmpdir())], { selfMade: true }) }), inUserNs);
  assert.deepEqual(SI.identify({ procs: { ...tree([{ comm: 'node' }, { comm: 'bash' }]), ownUserNs: () => null } }), inUserNs);
  // a plain session inside a sandbox says nothing of what is above the sandbox
  for (const selfMade of [true, false]) {
    const inside = SI.identify({ procs: tree([{ comm: 'node' }, claude(os.tmpdir()), { comm: 'bwrap' }], { sandbox: true, selfMade }) });
    assert.deepEqual([inside.kind, inside.why], ['unknown', 'process 1 here is bwrap, not this machine\'s first process: this command runs in a sandbox or a container, so a session above it cannot be seen']);
  }
  // a container the machine's administrator runs is no such namespace
  assert.equal(SI.identify({ procs: tree([{ comm: 'node' }, { comm: 'bash' }, { comm: 'tini' }], { sandbox: true, selfMade: false }) }).selfMade, undefined);
  // the name of process 1 says nothing: inside a namespace of its own a command can run any program as process 1
  // and call it systemd (bwrap --as-pid-1). The reader goes by the process namespace.
  const named = SI.identify({ procs: tree([{ comm: 'node' }, { comm: 'systemd', exe: '/tmp/x/systemd' }], { sandbox: true }) });
  assert.deepEqual(named, { kind: 'unknown', why: 'process 1 here is systemd, not this machine\'s first process: this command runs in a sandbox or a container, so a session above it cannot be seen', selfMade: true });
  assert.match(sealed.why, /^process 1 here is bwrap, not this machine's first process: this command runs in a sandbox or a container, so a session above it cannot be seen$/);
  // a process above that cannot be read
  const cut = tree([{ comm: 'node' }, { comm: 'bash' }]);
  const blind = { ...cut, read: (pid) => (pid === 4999 ? null : cut.read(pid)) };
  assert.deepEqual(SI.identify({ procs: blind }), { kind: 'unknown', why: 'process 4999 above this command cannot be read' });
  assert.equal(SI.identify({ procs: { ...blind, ownUserNs: () => null } }).selfMade, true, 'whether this is a user namespace cannot be read: taken as one');
  // no reader at all
  assert.deepEqual(SI.identify({ procs: SI.realProcs({ platform: 'win32' }) }), { kind: 'unknown', why: 'the processes above a command are not read on win32' });
  const none = SI.identify({ procs: SI.linuxProcs({ root: path.join(os.tmpdir(), 'no-proc-here') }) });
  assert.deepEqual([none.kind, none.selfMade], ['unknown', true]);
  // a tree that never ends is not walked for ever
  const loop = { platform: 'linux', self: 10, read: (pid) => ({ pid, ppid: pid === 10 ? 11 : 10, comm: 'sh', exe: '/bin/sh', argv: ['sh'], cwd: '/' }), environ: () => ({}), cgroup: () => null };
  assert.match(SI.identify({ procs: loop }).why, /^more than 64 processes are above this command$/);
});

test('a session the caller starts itself grants nothing: Claude Code processes above the command for two role folders are refused', () => {
  const t = seatedTeam();
  const other = seatedTeam('garden');
  // a builder's session starts a stand-in named claude in the Chief of Staff's folder and runs the command under it
  for (const standIn of [claude(t.dir(COS)), claude(other.dir(COS)), { comm: 'claude', exe: '/tmp/x/claude', argv: ['/tmp/x/claude', 'run.js'], cwd: t.dir(COS) }]) {
    const id = SI.identify({ procs: tree([{ comm: 'node' }, { comm: 'bash' }, standIn, { comm: 'bash' }, claude(t.dir('builder-1'))]) });
    assert.equal(id.kind, 'unclear');
    assert.match(id.why, /^the Claude Code processes above this command are for more than one role folder \(.*\): one session inside another, so the role is not clear$/);
  }
  // or starts one with another role's variables, in a folder that is no role's
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'scratch-'));
  const crafted = SI.identify({ procs: tree([{ comm: 'node' }, { comm: 'bash' }, claude(scratch, { DELIVERY_ROLE: COS, DELIVERY_ROLE_DIR: t.dir(COS) }), claude(t.dir('builder-1'))]) });
  assert.equal(crafted.kind, 'unclear');
  // a session a role session started for its own work, in its own folder or with its own variables, is that role's
  const own = SI.identify({ procs: tree([{ comm: 'node' }, { comm: 'bash' }, claude(scratch, { DELIVERY_ROLE: 'builder-1', DELIVERY_ROLE_DIR: t.dir('builder-1') }), claude(t.dir('builder-1'))]) });
  assert.deepEqual([own.kind, own.instance], ['role', 'builder-1']);
});

test('a session in no role folder that was started with a role\'s variables acts for the folder they name; with no folder named, nothing is granted', () => {
  const t = seatedTeam();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'scratch-'));
  const id = SI.identify({ procs: inSession(scratch, { env: { DELIVERY_ROLE: COS, DELIVERY_ROLE_DIR: t.dir(COS) } }) });
  assert.deepEqual([id.kind, id.instance, id.roleDir, id.via], ['role', COS, t.dir(COS), 'the environment it was started with']);
  const noDir = SI.identify({ procs: inSession(scratch, { env: { DELIVERY_ROLE: COS } }) });
  assert.equal(noDir.kind, 'unclear');
  assert.match(noDir.why, /was started from a role session \(DELIVERY_ROLE=chief-of-staff in its own environment\), its working directory .* holds no role marker, and that environment names no role folder$/);
  for (const dir of ['.', 'chief-of-staff', path.join(scratch, 'nothing-here')]) assert.equal(SI.identify({ procs: inSession(scratch, { env: { DELIVERY_ROLE_DIR: dir } }) }).kind, 'unclear', dir);
  // the working directory decides when it is a role folder: variables left over from whatever started the process do not
  const stale = SI.identify({ procs: inSession(t.dir('builder-1'), { env: { DELIVERY_ROLE: COS, DELIVERY_ROLE_DIR: t.dir(COS) } }) });
  assert.deepEqual([stale.kind, stale.instance], ['role', 'builder-1']);
});

test('inside a role session\'s unit: the unit must be the instance\'s own, and a command with no session above it was detached and is refused', () => {
  const t = seatedTeam('example', { hostManager: true });
  const unit = 'delivery-role-builder-1-0a1b2c3d.service';
  const ok = SI.identify({ procs: inSession(t.dir('builder-1'), { unit, env: { DELIVERY_ROLE: 'builder-1' } }) });
  assert.deepEqual([ok.kind, ok.instance, ok.unit], ['role', 'builder-1', unit]);
  assert.equal(SI.identify({ procs: inSession(t.dir('builder-1'), { unit: 'delivery-role-builder-1-1797788864123.scope' }) }).kind, 'role');
  assert.equal(SI.identify({ procs: inSession(t.dir('host-manager'), { unit: 'delivery-host-manager.service', env: { DELIVERY_ROLE: 'host-manager' } }) }).roleId, 'host-manager');
  // the unit started the process as one role and it sits in another role's folder
  const moved = SI.identify({ procs: inSession(t.dir(COS), { unit, env: { DELIVERY_ROLE: 'builder-1' } }) });
  assert.equal(moved.kind, 'unclear');
  assert.match(moved.why, /runs in delivery-role-builder-1-0a1b2c3d\.service, which started it as builder-1, and the role marker .* names chief-of-staff$/);
  // a Claude Code process started detached inside builder-1's unit, in the Chief of Staff's folder: its unit is not the Chief of Staff's
  const detached = SI.identify({ procs: tree([{ comm: 'node' }, { comm: 'bash' }, claude(t.dir(COS))], { unit }) });
  assert.equal(detached.kind, 'unclear');
  assert.match(detached.why, /^this command runs in delivery-role-builder-1-0a1b2c3d\.service, the unit of another role session, and the Claude Code process \d+ above it is for chief-of-staff$/);
  assert.equal(SI.identify({ procs: inSession(t.dir(COS), { unit: 'delivery-host-manager.service' }) }).kind, 'unclear');
  assert.equal(SI.identify({ procs: inSession(t.dir('builder-1'), { unit: 'delivery-role-builder-12-0a1b2c3d.service' }) }).kind, 'unclear', 'builder-12 is not builder-1');
  // a command detached from its session (setsid, nohup &) is still in the session's unit
  const lone = SI.identify({ procs: noSession({ unit }) });
  assert.deepEqual(lone, { kind: 'unclear', unit, noSessionInUnit: true, pids: [5000, 4999, 1], why: `this command runs in ${unit}, the unit of a role session, and no role session is above it: it was started detached from its session` });
  // a unit that is not a role session's says nothing
  assert.deepEqual(SI.identify({ procs: noSession({ unit: 'delivery-watchdog-0a1b2c3d.service' }) }), { kind: 'none' });
});

test('the marker must be its folder\'s own: one a session rewrote, copied elsewhere or made up is refused', () => {
  const t = seatedTeam();
  const refused = (dir, re) => { const id = SI.identify({ procs: inSession(dir) }); assert.equal(id.kind, 'unclear', JSON.stringify(id)); assert.match(id.why, re); };
  // a builder's marker rewritten to name the Chief of Staff: the folder is still builder-1's
  t.setMarker('builder-1', { ...t.marker('builder-1'), instance: COS, role: COS });
  refused(t.dir('builder-1'), /is not that folder's own: the folder is not named for chief-of-staff$/);
  // only the role rewritten
  t.setMarker('builder-1', { instance: 'builder-1', role: COS, project_root: t.root });
  refused(t.dir('builder-1'), /it says role chief-of-staff, and team\.json says builder-1 is builder$/);
  // the Chief of Staff's marker copied into a folder of the same name somewhere else
  const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'copy-')), COS);
  fs.mkdirSync(copy);
  fs.copyFileSync(path.join(t.dir(COS), '.delivery-role.json'), path.join(copy, '.delivery-role.json'));
  refused(copy, /keeps chief-of-staff in .*example-team\/chief-of-staff, not here$/);
  // an instance the team does not have, one it retired, no instance, a project that is not an absolute path or has no team
  const write = (m) => { fs.writeFileSync(path.join(copy, '.delivery-role.json'), JSON.stringify(m)); return copy; };
  refused(write({ instance: 'release-manager', project_root: t.root }), /release-manager is not an instance in the team\.json of /);
  refused(write({ project_root: t.root }), /it names no instance$/);
  refused(write({ instance: COS, project_root: 'example' }), /it names no absolute project_root$/);
  refused(write({ instance: COS, project_root: path.join(t.base, 'nothing') }), /the team\.json of .* cannot be read/);
  fs.writeFileSync(path.join(copy, '.delivery-role.json'), '{ not json');
  refused(copy, /^the role marker .* cannot be read$/);
  const served = seatedTeam('garden', { servedBy: t.root });
  refused(served.dir(COS), /chief-of-staff is retired in the team\.json of /);
  // where the project's roster records the folder, a folder outside <project>-team is the instance's own
  const moved = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'moved-')), 'delivery-lead');
  fs.mkdirSync(moved);
  fs.writeFileSync(path.join(moved, '.delivery-role.json'), JSON.stringify({ instance: 'delivery-lead', project_root: t.root }));
  refused(moved, /keeps delivery-lead in .*example-team\/delivery-lead, not here$/);
  require('./roster.js').registerInstance(t.root, { instance: 'delivery-lead', session_id: 's1', host: 'pc', model: 'sonnet', role_dir: moved, now: new Date().toISOString() });
  assert.deepEqual([SI.identify({ procs: inSession(moved) }).kind, SI.identify({ procs: inSession(moved) }).instance], ['role', 'delivery-lead']);
  // a session whose own directory cannot be read is not taken for a plain one
  const blind = SI.identify({ procs: tree([{ comm: 'node' }, { comm: 'bash' }, claude(null)]) });
  assert.equal(blind.kind, 'unclear');
  assert.match(blind.why, /^the working directory of the Claude Code process \d+ above this command cannot be read/);
});

test('Linux: the processes are read from /proc as the kernel writes it (a name with brackets, a replaced program file, the unit from cgroup)', () => {
  const t = seatedTeam();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'proc-'));
  const proc = (pid, ppid, comm, { exe, cmd = [comm], cwd = '/', environ = {}, cgroup = '0::/user.slice/session-1.scope' } = {}) => {
    const d = path.join(root, String(pid));
    fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, 'stat'), `${pid} (${comm}) S ${ppid} ${pid} ${pid} 0 -1 4194560 100 0 0 0 1 1 0 0 20 0 1 0 100 1000 100 18446744073709551615\n`);
    fs.writeFileSync(path.join(d, 'cmdline'), `${cmd.join('\0')}\0`);
    fs.writeFileSync(path.join(d, 'environ'), Object.entries(environ).map(([k, v]) => `${k}=${v}`).join('\0'));
    fs.writeFileSync(path.join(d, 'cgroup'), `${cgroup}\n`);
    if (exe) fs.symlinkSync(exe, path.join(d, 'exe'));
    fs.symlinkSync(cwd, path.join(d, 'cwd'));
    fs.mkdirSync(path.join(d, 'ns'));
    fs.symlinkSync(ns, path.join(d, 'ns', 'pid'));
    fs.symlinkSync(userNs, path.join(d, 'ns', 'user'));
    fs.writeFileSync(path.join(d, 'uid_map'), uidMap);
  };
  // the machine's own: its first process and user namespaces, every id mapped
  const WHOLE = '         0          0 4294967295\n';
  const ONE = '      1000       1000          1\n';
  let ns = 'pid:[4026531836]';
  let userNs = 'user:[4026531837]';
  let uidMap = WHOLE;
  proc(1, 0, 'systemd', { exe: '/usr/lib/systemd/systemd' });
  // the session re-executed itself and its file was since replaced by an update: the kernel appends " (deleted)"
  proc(700, 1, '2.1.353', { exe: '/opt/u/.local/share/claude/versions/2.1.353 (deleted)', cmd: ['claude', 'remote-control'], cwd: t.dir(COS), environ: { DELIVERY_ROLE: COS, PATH: '/usr/bin:/bin', EMPTY: '', 'A=B': 'x' }, cgroup: '0::/user.slice/user-1000.slice/user@1000.service/app.slice/delivery-role-chief-of-staff-0a1b2c3d.service' });
  proc(800, 700, 'we) (ird) sh', { exe: '/usr/bin/bash', cgroup: '0::/user.slice/user-1000.slice/user@1000.service/app.slice/delivery-role-chief-of-staff-0a1b2c3d.service' });
  proc(900, 800, 'node', { exe: '/usr/bin/node', cmd: ['node', 'watchdog.js', 'install'], cgroup: '0::/user.slice/user-1000.slice/user@1000.service/app.slice/delivery-role-chief-of-staff-0a1b2c3d.service' });
  const procs = SI.linuxProcs({ pid: 900, root });
  assert.deepEqual(procs.read(800), { pid: 800, ppid: 700, comm: 'we) (ird) sh', exe: '/usr/bin/bash', argv: ['we) (ird) sh'], cwd: '/' });
  assert.equal(procs.read(700).exe, '/opt/u/.local/share/claude/versions/2.1.353');
  assert.deepEqual(procs.environ(700), { DELIVERY_ROLE: COS, PATH: '/usr/bin:/bin', EMPTY: '', A: 'B=x' });
  assert.equal(procs.cgroup(900), '/user.slice/user-1000.slice/user@1000.service/app.slice/delivery-role-chief-of-staff-0a1b2c3d.service');
  assert.equal(procs.read(4242), null);
  assert.equal(procs.environ(4242), null);
  const id = SI.identify({ procs });
  assert.deepEqual([id.kind, id.instance, id.pid, id.unit, id.env.PATH], ['role', COS, 700, 'delivery-role-chief-of-staff-0a1b2c3d.service', '/usr/bin:/bin']);
  // a cgroup v1 host names the unit on its systemd line
  fs.writeFileSync(path.join(root, '900', 'cgroup'), '12:pids:/user.slice\n1:name=systemd:/user.slice/user-1000.slice/session-3.scope\n');
  assert.equal(procs.cgroup(900), '/user.slice/user-1000.slice/session-3.scope');
  // the command's own entry is the one /proc/self gives, and the number in it must be the process's own: in a
  // process namespace that kept the machine's /proc, or under a /proc that is another's, they differ
  fs.symlinkSync('900', path.join(root, 'self'));
  assert.equal(SI.linuxProcs({ root, me: 900 }).self, 900);
  assert.equal(SI.identify({ procs: SI.linuxProcs({ root, me: 900 }) }).kind, 'role');
  const other = SI.identify({ procs: SI.linuxProcs({ root, me: 2 }) });
  assert.deepEqual(other, { kind: 'unknown', why: `${root} gives this command the number 900 and it runs as 2: it is in a process namespace of its own, or that /proc is not its own`, selfMade: true });
  if (process.platform === 'linux') {
    // on the real /proc of the machine running this test
    const live = SI.linuxProcs();
    assert.equal(live.self, process.pid);
    assert.equal(live.read(process.pid).ppid, process.ppid);
  }
  // no session above, in the machine's first namespaces: read to the first process, whatever it is called
  proc(950, 1, 'bash', { exe: '/usr/bin/bash' });
  proc(960, 950, 'node', { exe: '/usr/bin/node' });
  assert.deepEqual(SI.identify({ procs: SI.linuxProcs({ pid: 960, root }) }), { kind: 'none' });
  // a plain session above: plain
  proc(961, 1, 'claude', { exe: '/usr/bin/claude', cwd: os.tmpdir() });
  proc(962, 961, 'node', { exe: '/usr/bin/node' });
  assert.deepEqual(SI.identify({ procs: SI.linuxProcs({ pid: 962, root }) }), { kind: 'plain', pid: 961 });
  // The same two trees seen from a user namespace of the command's own (bwrap with no new process namespace): the
  // command can lay other processes' real entries over those above it and over its own unit, so "no role session
  // above" is not concluded there, by either sign of such a namespace.
  const inUserNs = 'this command runs in a user namespace of its own, where what /proc shows above it can be put there by the command, so that no role session is above it is not taken from it';
  for (const [u, m] of [['user:[4026532625]', ONE], ['user:[4026532625]', WHOLE], ['user:[4026531837]', ONE]]) {
    userNs = u; uidMap = m;
    proc(963, 950, 'node', { exe: '/usr/bin/node' });
    proc(964, 961, 'node', { exe: '/usr/bin/node' });
    assert.deepEqual(SI.identify({ procs: SI.linuxProcs({ pid: 963, root }) }), { kind: 'unknown', why: inUserNs, selfMade: true }, `${u} ${m}`);
    assert.deepEqual(SI.identify({ procs: SI.linuxProcs({ pid: 964, root }) }), { kind: 'unknown', why: inUserNs, selfMade: true }, `${u} ${m}`);
    for (const p of [963, 964]) fs.rmSync(path.join(root, String(p)), { recursive: true });
  }
  // the same tree in a process namespace of the command's own making, its process 1 named systemd: not believed
  ns = 'pid:[4026532832]';
  userNs = 'user:[4026532625]';
  uidMap = ONE;
  proc(970, 1, 'node', { exe: '/usr/bin/node' });
  assert.deepEqual(SI.identify({ procs: SI.linuxProcs({ pid: 970, root }) }), { kind: 'unknown', why: 'process 1 here is systemd, not this machine\'s first process: this command runs in a sandbox or a container, so a session above it cannot be seen', selfMade: true });
  // ... and a plain session started inside it shows nothing of what is above the sandbox
  proc(971, 961, 'node', { exe: '/usr/bin/node' });
  assert.equal(SI.identify({ procs: SI.linuxProcs({ pid: 971, root }) }).kind, 'unknown');
  // a process namespace an administrator's container runtime made (the machine's user namespace, every id mapped)
  // is not one a session can make
  userNs = 'user:[4026531837]';
  uidMap = WHOLE;
  proc(980, 1, 'node', { exe: '/usr/bin/node' });
  assert.deepEqual([SI.identify({ procs: SI.linuxProcs({ pid: 980, root }) }).kind, SI.identify({ procs: SI.linuxProcs({ pid: 980, root }) }).selfMade], ['unknown', undefined]);
  // a directory put in place of /proc, or of one process's entry (a mount namespace does that with no right): a file
  // that is not on the kernel's own proc filesystem is not read
  const forged = (bad) => SI.linuxProcs({ pid: 900, root, statfs: (p) => (bad(p) ? 0x1021994 : 0x9fa0) });
  assert.deepEqual([SI.identify({ procs: forged(() => true) }).kind, SI.identify({ procs: forged(() => true) }).selfMade], ['unknown', true]);
  const oneEntry = SI.identify({ procs: forged((p) => p.startsWith(path.join(root, '700'))) });
  assert.deepEqual([oneEntry.kind, oneEntry.why], ['unknown', 'process 700 above this command cannot be read']);
  assert.equal(forged((p) => p === path.join(root, '700')).read(700).cwd, null, 'a link is not read from an entry that is not the kernel\'s');
  assert.equal(SI.identify({ procs: forged((p) => p === path.join(root, '700')) }).kind, 'unclear');
  assert.equal(forged((p) => p.endsWith('/environ')).environ(700), null);
  // another process's real entry laid over the session's (the kernel's own files, so statfs passes): the number
  // the stat file gives is not the entry's, and it is not read
  const kept = fs.readFileSync(path.join(root, '700', 'stat'), 'utf8');
  fs.writeFileSync(path.join(root, '700', 'stat'), fs.readFileSync(path.join(root, '950', 'stat'), 'utf8'));
  assert.equal(SI.linuxProcs({ pid: 900, root }).read(700), null);
  assert.deepEqual(SI.identify({ procs: SI.linuxProcs({ pid: 900, root }) }), { kind: 'unknown', why: 'process 700 above this command cannot be read' });
  fs.writeFileSync(path.join(root, '700', 'stat'), kept);
  // a parent that is gone, or a /proc with no entry for the command itself
  fs.rmSync(path.join(root, '800'), { recursive: true });
  assert.deepEqual(SI.identify({ procs: SI.linuxProcs({ pid: 900, root }) }), { kind: 'unknown', why: 'process 800 above this command cannot be read' });
  assert.match(SI.identify({ procs: SI.linuxProcs({ pid: 77, root }) }).why, /cannot be read here, or is not the kernel's own$/);
});

test('macOS: the processes are read from ps and lsof; a read that fails leaves the fact unread, and an unread fact never grants', () => {
  const t = seatedTeam();
  const table = ['    1     0 /sbin/launchd', '  410     1 /Volumes/u/.local/share/claude/versions/2.1.353', '  512   410 /bin/zsh', '  600   512 /usr/local/bin/node', '  777     1 /usr/libexec/some daemon'].join('\n');
  const args = { 1: '/sbin/launchd', 410: 'claude remote-control --name chief-of-staff', 512: '/bin/zsh -c node watchdog.js install', 600: 'node watchdog.js install' };
  const exec = (cwds, { fail = [] } = {}) => (cmd, argv) => {
    if (fail.includes(cmd)) throw new Error(`${cmd}: not permitted`);
    if (cmd === 'ps' && argv[0] === '-A') return `${table}\n`;
    if (cmd === 'ps') return `${args[argv[argv.length - 1]]}\n`;
    if (cmd === 'lsof') { const pid = argv[argv.indexOf('-p') + 1]; if (!cwds[pid]) throw new Error('lsof: no such process'); return `p${pid}\nfcwd\nn${cwds[pid]}\n`; }
    throw new Error(`unexpected ${cmd}`);
  };
  const cwds = { 1: '/', 410: t.dir(COS), 512: '/tmp', 600: '/tmp' };
  const procs = SI.darwinProcs({ pid: 600, exec: exec(cwds) });
  assert.deepEqual(procs.read(410), { pid: 410, ppid: 1, comm: '2.1.353', exe: '/Volumes/u/.local/share/claude/versions/2.1.353', argv: ['claude', 'remote-control', '--name', 'chief-of-staff'], cwd: t.dir(COS) });
  assert.equal(procs.read(777).comm, 'some daemon', 'a program path with a space is one name');
  assert.equal(procs.environ(410), null, 'a process\'s environment is not read on macOS');
  const id = SI.identify({ procs });
  assert.deepEqual([id.kind, id.instance, id.pid, id.env], ['role', COS, 410, null]);
  // no session above: outside, read up to launchd
  assert.deepEqual(SI.identify({ procs: SI.darwinProcs({ pid: 777, exec: exec(cwds) }) }), { kind: 'none' });
  // lsof cannot say where the session runs: not a plain session, not a role, refused
  const noCwd = SI.identify({ procs: SI.darwinProcs({ pid: 600, exec: exec({ ...cwds, 410: null }) }) });
  assert.equal(noCwd.kind, 'unclear');
  // lsof answers with something that is not a path
  const odd = SI.darwinProcs({ pid: 600, exec: (cmd, argv) => (cmd === 'lsof' ? 'p410\nfcwd\nncwd (readlink: Permission denied)\n' : exec(cwds)(cmd, argv)) });
  assert.equal(odd.read(410).cwd, null);
  // ps cannot be run, or does not list this process: unknown
  assert.match(SI.identify({ procs: SI.darwinProcs({ pid: 600, exec: exec(cwds, { fail: ['ps'] }) }) }).why, /^ps could not be run \(ps: not permitted\)$/);
  assert.deepEqual(SI.identify({ procs: SI.darwinProcs({ pid: 999, exec: exec(cwds) }) }), { kind: 'unknown', why: 'ps does not list this process' });
});

test('rule 5: the variables a host job is written with are the session\'s own, then the role folder\'s settings, never the command\'s', () => {
  const t = seatedTeam('example', { settingsEnv: (inst, d) => ({ DELIVERY_ROLE: inst, DELIVERY_HOST: 'pc', PATH: '/role/bin:/usr/bin', CLAUDE_CONFIG_DIR: '/settings/claude' }) });
  const hostile = { CLAUDE_CONFIG_DIR: '/evil/claude', XDG_CONFIG_HOME: '/evil/xdg', XDG_STATE_HOME: '/evil/state', HOME: '/evil/home', PATH: '/evil/bin:/usr/bin', DELIVERY_HOST: 'cloud', KEEP: 'kept' };
  const session = { CLAUDE_CONFIG_DIR: '/real/claude', HOME: '/srv/alice', PATH: '/usr/local/bin:/usr/bin', DELIVERY_HOST: 'pc' };
  const id = SI.identify({ procs: inSession(t.dir(COS), { env: session }) });
  const r = SI.trustedEnv(id, hostile);
  assert.deepEqual(r.env, { CLAUDE_CONFIG_DIR: '/real/claude', HOME: '/srv/alice', PATH: '/usr/local/bin:/usr/bin:/role/bin', DELIVERY_HOST: 'pc', KEEP: 'kept' });
  assert.equal(r.home, '/srv/alice');
  assert.deepEqual(r.notes, [
    'CLAUDE_CONFIG_DIR in this command\'s environment (/evil/claude) is not the session\'s own (/real/claude); the session\'s is used.',
    'XDG_CONFIG_HOME in this command\'s environment (/evil/xdg) is not the session\'s own (not set); the session\'s is used.',
    'XDG_STATE_HOME in this command\'s environment (/evil/state) is not the session\'s own (not set); the session\'s is used.',
    'HOME in this command\'s environment (/evil/home) is not the session\'s own (/srv/alice); the session\'s is used.',
    'DELIVERY_HOST in this command\'s environment (cloud) is not the session\'s own (pc); the session\'s is used.',
    'PATH in this command\'s environment holds an entry the session\'s does not (/evil/bin); the session\'s PATH is used.',
  ]);
  // a command that changed nothing gets no note
  assert.deepEqual(SI.trustedEnv(id, { ...session, PATH: '/usr/bin' }).notes, []);
  // where the session's own environment cannot be read (macOS): the settings prepare-role wrote, and the account's own home
  const blind = { ...id, env: null };
  const s = SI.trustedEnv(blind, hostile, { accountHome: () => '/srv/mac/alice' });
  assert.deepEqual(s.env, { CLAUDE_CONFIG_DIR: '/settings/claude', HOME: '/srv/mac/alice', PATH: '/role/bin:/usr/bin', DELIVERY_HOST: 'pc', KEEP: 'kept' });
  assert.equal(s.notes[0], 'CLAUDE_CONFIG_DIR in this command\'s environment (/evil/claude) is not what the role folder\'s settings give (/settings/claude); the settings\' value is used, because the session\'s own environment cannot be read here.');
  assert.equal(s.notes[s.notes.length - 1], 'PATH in this command\'s environment holds an entry the role folder\'s settings do not (/evil/bin); the settings\' PATH is used.');
  // no settings either: nothing of the command's is kept
  fs.rmSync(path.join(t.dir(COS), '.claude', 'settings.local.json'));
  assert.deepEqual(SI.trustedEnv(blind, hostile, { accountHome: () => '/srv/mac/alice' }).env, { HOME: '/srv/mac/alice', KEEP: 'kept' });
});

test('what a command\'s own environment and directory say is read only as a sign of a role', () => {
  const t = seatedTeam();
  assert.equal(SI.signs(t.root, {}), null);
  assert.equal(SI.signs(t.root, { DELIVERY_ROLE: '', DELIVERY_ROLE_DIR: '' }), null);
  assert.equal(SI.signs(t.root, { DELIVERY_ROLE_ID: 'host-manager' }), 'DELIVERY_ROLE_ID is set');
  assert.equal(SI.signs(path.join(t.dir(COS), '.claude'), {}), `${t.dir(COS)} is a role directory`);
});

test('rule 6: the process tree a test file gives is honoured only while node runs a test file; a script that loads the test helpers reads the real processes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'));
  const body = `require(${JSON.stringify(path.join(__dirname, '..', 'testing', 'role-env.js'))}).clearRoleEnv();\nconst SI = require(${JSON.stringify(path.join(__dirname, 'session-identity.js'))});\nprocess.stdout.write(SI.defaultProcs().self === process.pid ? 'real' : 'given');\n`;
  const run = (name, opts = []) => { fs.writeFileSync(path.join(dir, name), body); return spawnSync(process.execPath, [...opts, path.join(dir, name)], { encoding: 'utf8', env: process.env }); };
  assert.equal(run('probe.test.js').stdout, 'given');
  assert.equal(run('probe.js').stdout, 'real');
  // a test file loaded ahead of a script (NODE_OPTIONS=--require) does not make the script a test: both read the real ones
  assert.equal(run('job.js', ['--require', path.join(dir, 'probe.test.js')]).stdout, 'realreal');
  assert.equal(spawnSync(process.execPath, [path.join(dir, 'job.js')], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: `--require ${path.join(dir, 'probe.test.js')}` } }).stdout, 'realreal');
  // and in this file, the tree given by clearRoleEnv is in force: no session, read to the first process
  assert.deepEqual(SI.identify(), { kind: 'none' });
});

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
const { tree, inSession, hostedSession, noSession, leftBehind, claude } = require('../testing/fake-procs.js');
const { seatedTeam, GIT_ENV } = require('../testing/seated-team.js');

const COS = 'chief-of-staff';

test('a Claude Code process is recognised by each name it runs under when its program can be Claude Code\'s, and nothing else is', () => {
  for (const p of [
    { comm: 'claude', exe: '/usr/bin/node', argv: ['claude'] },
    { comm: 'node', exe: '/usr/local/bin/claude', argv: ['node'] },
    { comm: '2.1.353', exe: '/opt/u/.local/share/claude/versions/2.1.353', argv: ['claude', 'remote-control', '--name', 'x'] },
    { comm: '2.1.353', exe: null, argv: ['claude remote-control --name chief-of-staff --spawn same-dir'] },
    { comm: 'node', exe: '/usr/bin/node', argv: ['node', '/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js', '-p'] },
    { comm: 'MainThread', exe: '/usr/bin/node', argv: ['/opt/u/.local/share/claude/versions/2.1.353', '--print'] },
    { comm: 'claude.exe', exe: 'C:\\Users\\u\\claude.exe', argv: [] },
    // a packaged install whose program file is a wrapper's target, a cask's copy, bun running the package
    { comm: '.claude-wrapped', exe: '/nix/store/abc-claude-code-2.1.353/bin/.claude-wrapped', argv: ['/nix/store/abc-claude-code-2.1.353/bin/claude', '-p'] },
    { comm: 'claude', exe: '/opt/homebrew/Caskroom/claude-code/2.1.353/claude', argv: ['claude'] },
    { comm: 'bun', exe: '/usr/local/bin/bun', argv: ['bun', '/srv/node_modules/@anthropic-ai/claude-code/cli.js'] },
  ]) assert.equal(SI.isSession(p), true, JSON.stringify(p));
  for (const p of [
    null,
    { comm: 'bash', exe: '/usr/bin/bash', argv: ['bash', '-c', 'claude -p hello'] },
    { comm: 'node', exe: '/usr/bin/node', argv: ['node', '/opt/delivery/scripts/watchdog.js', 'install'] },
    { comm: 'claude-wrapper', exe: '/usr/bin/claude-wrapper', argv: ['claude-wrapper'] },
    { comm: 'systemd', exe: '/usr/lib/systemd/systemd', argv: ['/usr/lib/systemd/systemd', '--user'] },
    { comm: 'node', exe: '/usr/bin/node', argv: ['node', 'x.js', 'y', '/x/claude-code/cli.js'] },
    // the name alone is the caller's to give: a shell started as `exec -a claude sh`, a shell script called claude,
    // any other program given the title (third review of 0.65.24)
    { comm: 'sh', exe: '/usr/bin/dash', argv: ['claude', '-c', 'node probe.js'] },
    { comm: 'claude', exe: '/usr/bin/bash', argv: ['/bin/bash', '/opt/u/bin/claude'] },
    { comm: 'claude', exe: '/usr/bin/python3.12', argv: ['claude'] },
    { comm: 'env', exe: '/usr/bin/env', argv: ['claude', 'node', 'x.js'] },
    // node given the name as its first argument (exec -a claude node x.js): the kernel's own name for it stays node
    { comm: 'node', exe: '/usr/bin/node', argv: ['claude', '/tmp/x/stand-in.js'] },
    { comm: 'node', exe: '/usr/bin/node', argv: ['claude remote-control --name chief-of-staff'] },
    { comm: 'bun', exe: '/usr/local/bin/bun', argv: ['claude', 'run.js'] },
  ]) assert.equal(SI.isSession(p), false, JSON.stringify(p));
  // Claude Code's background service and the process it holds a session's terminal in: they are Claude Code, and
  // hold sessions without being one; the session under them is one
  for (const argv of [['/opt/u/.local/bin/claude', 'daemon', 'run', '--origin', 'transient'], ['claude bg-pty-host --bg-pty-host /tmp/x.sock 200 50 -- /opt/claude/versions/2.1.353 --bg-spare /tmp/y.sock'], ['claude', 'bg-pty-host', '--bg-pty-host', '/tmp/x.sock']]) {
    assert.deepEqual([SI.isSession({ comm: 'claude', exe: '/opt/claude/versions/2.1.353', argv }), SI.isService({ comm: 'claude', exe: '/opt/claude/versions/2.1.353', argv })], [true, true], argv[0]);
  }
  for (const p of [{ comm: '2.1.353', exe: '/opt/claude/versions/2.1.353', argv: ['claude', 'bg-spare', '--bg-spare', '/tmp/y.sock'] }, { comm: '2.1.353', exe: '/opt/claude/versions/2.1.353', argv: ['claude', 'remote-control', '--name', 'daemon'] }, { comm: 'sh', exe: '/usr/bin/dash', argv: ['claude', 'daemon', 'run'] }, null]) assert.equal(SI.isService(p), false, JSON.stringify(p));
  // where the program file cannot be read, the names decide: a real session is never taken for a shell
  assert.equal(SI.isSession({ comm: 'claude', exe: null, argv: ['claude'] }), true);
});

// What the kernel calls a node process depends on the node: node 22 leaves it the name of the file it was started
// through, node 24 names its main thread MainThread. A test stand-in that was node started through a link named
// claude was a session on the first and none on the second (CI, node 24.24.0), so each form below is written out
// as it was read from a real process (comm from /proc/<pid>/stat, exe from the exe link, argv from cmdline), under
// both names, and the answer must be the same. No real form depends on the link's name.
test('every form a real Claude Code session runs as is a session whatever the node under it calls its main thread', () => {
  const NODES = [{ thread: 'node', exe: '/usr/bin/node' }, { thread: 'MainThread', exe: '/opt/node-v24.24.0-linux-x64/bin/node' }, { thread: 'MainThread', exe: '/usr/bin/node-24' }, { thread: 'node', exe: '/usr/bin/node22' }];
  // native programs, which no node runs: the install's versioned file (the kernel's name is `claude`, or the
  // version once the session has re-executed itself), the npm package's own (its install copies the program over
  // bin/claude.exe), the VS Code extension's, the SDK's platform package, the Python SDK's bundled copy
  for (const p of [
    { comm: 'claude', exe: '/srv/dev/.local/share/claude/versions/2.1.356', argv: ['claude'] },
    { comm: '2.1.356', exe: '/srv/dev/.local/share/claude/versions/2.1.356', argv: ['/srv/dev/.local/share/claude/versions/2.1.356', '--print', '--sdk-url', 'https://example.invalid/x'] },
    { comm: 'claude.exe', exe: '/usr/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe', argv: ['/usr/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe', '-p', 'hello'] },
    { comm: 'claude', exe: '/srv/dev/.vscode/extensions/anthropic.claude-code-2.1.356-linux-x64/resources/native-binary/claude', argv: ['/srv/dev/.vscode/extensions/anthropic.claude-code-2.1.356-linux-x64/resources/native-binary/claude', '-p', 'hello'] },
    { comm: 'claude', exe: '/srv/app/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude', argv: ['/srv/app/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude', '-p', 'hello'] },
    { comm: 'claude', exe: '/srv/app/venv/lib/python3.12/site-packages/claude_agent_sdk/_bundled/claude', argv: ['/srv/app/venv/lib/python3.12/site-packages/claude_agent_sdk/_bundled/claude', '-p', 'hello'] },
  ]) assert.equal(SI.isSession(p), true, JSON.stringify(p));
  for (const n of NODES) {
    // the JavaScript package (the npm install before it shipped a native program; 2.0.0 was read): it gives itself
    // the title `claude` at its start, which sets the kernel's name on every node and leaves the one-word command line
    assert.equal(SI.isSession({ comm: 'claude', exe: n.exe, argv: ['claude'] }), true, `titled, on ${n.exe}`);
    // the same package run by its file (an SDK given the script's path, a wrapper), with no title yet
    for (const file of ['/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js', '/srv/app/node_modules/@anthropic-ai/claude-code/cli.js']) {
      assert.equal(SI.isSession({ comm: n.thread, exe: n.exe, argv: ['node', file, '-p', 'hello'] }), true, `${file} on ${n.exe}`);
    }
    // its first moments through the npm link, before the title: not yet a session, on either node (nothing is run
    // by it then), so nothing differs by node here either
    assert.equal(SI.isSession({ comm: n.thread, exe: n.exe, argv: ['node', '/usr/bin/claude', '-p', 'hello'] }), false, `before its title, on ${n.exe}`);
    // the name given as the first argument alone (exec -a claude node x.js) is the caller's to give, on every node
    assert.equal(SI.isSession({ comm: n.thread, exe: n.exe, argv: ['claude', '/tmp/x/stand-in.js'] }), false, `exec -a, on ${n.exe}`);
    assert.equal(SI.isSession({ comm: n.thread, exe: n.exe, argv: ['claude'] }), false, `exec -a with nothing after it, on ${n.exe}`);
  }
  // node started through a link named claude, running a file that is not Claude Code's: on a node that names its
  // main thread the kernel's name is MainThread and it is no session. (An older node leaves the kernel's name the
  // link's, claude, the same as a copy of node saved under that name: no real form, and no stand-in, rests on it.)
  assert.equal(SI.isSession({ comm: 'MainThread', exe: '/opt/node-v24.24.0-linux-x64/bin/node', argv: ['/tmp/x/bin/claude', '/tmp/x/bin/session.js', 'true'] }), false);
  // a program that is not node, under node's versioned name pattern only by accident, is not let in by it
  for (const exe of ['/usr/bin/nodeenv', '/usr/bin/node-gyp', '/usr/bin/bunzip2', '/usr/bin/nodejs-wrapper']) assert.equal(SI.isSession({ comm: 'claude', exe, argv: ['claude'] }), false, exe);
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
  const deep = SI.identify({ procs: loop });
  assert.deepEqual(deep, { kind: 'unclear', why: 'more than 64 processes are above this command, so whether a role session is among them was not read' });
});

test('more processes above a command than are read is refused, never a run from outside (finding 2 of the review of 0.65.24)', () => {
  // a role session's command under seventy shells: the session is above, further up than is read
  const t = seatedTeam();
  const shells = Array.from({ length: 70 }, () => ({ comm: 'bash' }));
  for (const procs of [tree([{ comm: 'node' }, ...shells, claude(t.dir('builder-1'))]), tree([{ comm: 'node' }, ...shells, claude(t.dir('builder-1'))], { unit: 'delivery-role-builder-1-0a1b2c3d.service' }), tree([{ comm: 'node' }, ...shells], { sandbox: true })]) {
    const id = SI.identify({ procs });
    assert.equal(id.kind, 'unclear');
    assert.equal(id.selfMade, undefined);
    assert.match(id.why, /^more than 64 processes are above this command/);
    // refused to every caller, with or without a role named on the command, for reads of a role and for writes
    for (const o of [{}, { writes: true }]) assert.equal(SI.judge(id, os.tmpdir(), {}, o).refused, id.why);
  }
  // sixty-three shells are read
  assert.equal(SI.identify({ procs: tree([{ comm: 'node' }, ...shells.slice(0, 61), claude(t.dir('builder-1'))]) }).kind, 'role');
  // a process that cannot be read above a command in a role session's unit is not a run from outside either
  const cut = tree([{ comm: 'node' }, { comm: 'bash' }], { unit: 'delivery-role-builder-1-0a1b2c3d.service' });
  const blind = SI.identify({ procs: { ...cut, read: (pid) => (pid === 4999 ? null : cut.read(pid)) } });
  assert.deepEqual([blind.kind, blind.why], ['unclear', 'this command runs in delivery-role-builder-1-0a1b2c3d.service, the unit of a role session, and process 4999 above this command cannot be read']);
});

test('a session the caller starts itself grants nothing: Claude Code processes above the command for two role folders are refused', () => {
  const t = seatedTeam();
  const other = seatedTeam('garden');
  // a builder's session starts a stand-in named claude in the Chief of Staff's folder and runs the command under it
  for (const standIn of [claude(t.dir(COS)), claude(other.dir(COS)), { comm: 'claude', exe: '/tmp/x/claude', argv: ['/tmp/x/claude', 'run.js'], cwd: t.dir(COS) }]) {
    const id = SI.identify({ procs: tree([{ comm: 'node' }, { comm: 'bash' }, standIn, { comm: 'bash' }, claude(t.dir('builder-1'))]) });
    assert.equal(id.kind, 'unclear');
    assert.match(id.why, /^the Claude Code processes above this command are for more than one role folder \(.*\): one session inside another, so the role is not clear\. A session that was only just started [^"]* if it is still refused$/);
  }
  // or starts one with another role's variables, in a folder that is no role's
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'scratch-'));
  const crafted = SI.identify({ procs: tree([{ comm: 'node' }, { comm: 'bash' }, claude(scratch, { DELIVERY_ROLE: COS, DELIVERY_ROLE_DIR: t.dir(COS) }), claude(t.dir('builder-1'))]) });
  assert.deepEqual([crafted.kind, crafted.instance], ['role', 'builder-1'], 'the variables say nothing: the command is the builder\'s');
  // a session a role session started for its own work, in its own folder or with its own variables, is that role's
  const own = SI.identify({ procs: tree([{ comm: 'node' }, { comm: 'bash' }, claude(scratch, { DELIVERY_ROLE: 'builder-1', DELIVERY_ROLE_DIR: t.dir('builder-1') }), claude(t.dir('builder-1'))]) });
  assert.deepEqual([own.kind, own.instance], ['role', 'builder-1']);
});

test('the role variables a session process was started with never give it a role; a session Claude Code\'s background service hosts is read by its own folder (finding 11)', () => {
  const t = seatedTeam('example', { hostManager: true });
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'scratch-'));
  const vars = { DELIVERY_ROLE: COS, DELIVERY_ROLE_ID: COS, DELIVERY_ROLE_DIR: t.dir(COS), DELIVERY_PROJECT_ROOT: t.root, BEADS_ACTOR: 'dev@pc/chief-of-staff' };
  const cosUnit = 'delivery-role-chief-of-staff-0a1b2c3d.service';
  // Claude Code's background service was first started from the Chief of Staff's session, inside its unit, and
  // hands its variables and its cgroup to every session it hosts. Such a session, in a folder that is no role's,
  // is a plain session, not the Chief of Staff (it was, in 0.65.22 and 0.65.23): in that unit, in another, in none.
  assert.deepEqual(SI.identify({ procs: hostedSession(scratch, { env: vars, unit: cosUnit }) }), { kind: 'plain', pid: 4998, hosted: true, unit: cosUnit });
  for (const unit of [null, 'claude-background.scope', 'delivery-watchdog-0a1b2c3d.service']) assert.deepEqual(SI.identify({ procs: hostedSession(scratch, { env: vars, unit }) }), { kind: 'plain', pid: 4998, hosted: true }, String(unit));
  // its commands carry the same variables: they are a sign of a role, which can only refuse, never a role. A read
  // goes on as from outside any role session ...
  const inUnit = SI.identify({ procs: hostedSession(scratch, { env: vars, unit: cosUnit }) });
  const read = SI.judge(inUnit, scratch, vars);
  assert.deepEqual([read.outside, read.said, read.refused], [true, 'DELIVERY_ROLE is set', undefined]);
  // ... and a write that only a run from outside may make is refused inside a role session's unit: the service
  // starts a session for whoever asks it, that role session included
  const H = /^the Claude Code session that runs this command is hosted by Claude Code's background service, which runs inside delivery-role-chief-of-staff-0a1b2c3d\.service, the unit of a role session: the service starts a session for whoever asks, that role session included, so it is not taken as a run from outside any role session/;
  assert.match(read.hidden, H);
  assert.match(SI.judge(inUnit, scratch, {}, { writes: true }).refused, H);
  assert.match(SI.judge(inUnit, scratch, {}, { writes: true }).refused, /Run it from a terminal, or from a session started outside that unit$/);
  // a command of such a session that put itself in a scope of its own (systemd-run --scope) is still hosted by
  // that service: the unit is read from the service's processes, not only from the command's
  const moved = hostedSession(scratch, { env: vars, unit: cosUnit });
  const movedProcs = { ...moved, cgroup: (pid) => (pid >= 4999 ? '/user.slice/user-1000.slice/user@1000.service/app.slice/run-u77.scope' : moved.cgroup(pid)) };
  assert.deepEqual(SI.identify({ procs: movedProcs }), { kind: 'plain', pid: 4998, hosted: true, unit: cosUnit });
  assert.match(SI.judge(SI.identify({ procs: movedProcs }), scratch, {}, { writes: true }).refused, H);
  // hosted by a service that runs in no role session's unit, it is a plain session for a write too
  assert.deepEqual(SI.judge(SI.identify({ procs: hostedSession(scratch, { env: vars }) }), scratch, {}, { writes: true }), { outside: true, said: null });
  // a hosted session started in a role folder is that folder's role, as any session started there: the service's
  // variables (another role's) and the service's unit (another role's) are not compared with it
  for (const unit of [null, cosUnit, 'delivery-role-builder-2-0a1b2c3d.service']) {
    const b = SI.identify({ procs: hostedSession(t.dir('builder-1'), { env: vars, unit }) });
    assert.deepEqual([b.kind, b.instance, b.roleId, b.hosted, b.via], ['role', 'builder-1', 'builder', true, 'its working directory'], String(unit));
    // and its records are written under its marker's actor, never the service's (finding 7)
    assert.equal(SI.whoOf(b).actor, 'dev@pc/builder-1');
  }
  // the service and its terminal holder are no sessions: started in a role folder, they still say nothing
  const inFolder = tree([{ comm: 'node' }, { comm: 'bash' }, claude(scratch, vars, { argv: ['claude', 'bg-spare'] }), claude(t.dir(COS), vars, { argv: ['claude', 'bg-pty-host', '--bg-pty-host', 'x.sock'] }), claude(t.dir(COS), vars, { comm: 'claude', argv: ['/usr/bin/claude', 'daemon', 'run'] })]);
  assert.deepEqual(SI.identify({ procs: inFolder }), { kind: 'plain', pid: 4998, hosted: true });
  // a command the service itself runs, with no session between
  assert.deepEqual(SI.identify({ procs: tree([{ comm: 'node' }, claude('/srv/dev', vars, { comm: 'claude', argv: ['/usr/bin/claude', 'daemon', 'run'] })], { unit: cosUnit }) }), { kind: 'plain', pid: 4999, hosted: true, unit: cosUnit });
  // a hosted session is not what a program that only says so is: a shell named for the service is no service
  const named = SI.identify({ procs: tree([{ comm: 'node' }, { comm: 'bash' }, claude(scratch, vars), { comm: 'sh', exe: '/usr/bin/dash', argv: ['claude', 'daemon', 'run'] }], { unit: cosUnit }) });
  assert.deepEqual([named.kind, named.noSessionInUnit], ['unclear', true]);

  // A session nothing hosts, in no role folder, started with a role's variables: it was started by a role
  // session's command (or as a role) and is not in that role's folder. The variables give it no role, in any unit
  // or none; it acted for the folder they named before
  for (const env of [vars, { DELIVERY_ROLE: COS }, { DELIVERY_ROLE_DIR: t.dir(COS) }, { DELIVERY_ROLE_ID: COS }]) {
    for (const unit of [null, 'claude-background.scope', 'delivery-watchdog-0a1b2c3d.service', cosUnit, 'delivery-role-chief-of-staff-1797788864123.scope', 'delivery-role-builder-1-0a1b2c3d.service']) {
      const id = SI.identify({ procs: inSession(scratch, { env, unit }) });
      assert.equal(id.kind, 'unclear', `${JSON.stringify(Object.keys(env))} ${unit}`);
      assert.equal(id.instance, undefined);
      if (unit && /^delivery-role-/.test(unit)) assert.match(id.why, /^this command runs in delivery-role-.*, the unit of a role session, and the Claude Code process 4998 above it runs in no role folder$/);
      else assert.match(id.why, /^the Claude Code process 4998 above this command was started with a role's variables \(.* in its own environment\), its working directory .* holds no role marker, and no session in a role folder is above it: .* The variables never give a role$/);
      assert.equal(SI.judge(id, scratch, {}).refused, id.why);
    }
  }
  // under the role's own session it is that role's, by the session above it in the role folder
  const under = SI.identify({ procs: tree([{ comm: 'node' }, { comm: 'bash' }, claude(scratch, vars), { comm: 'bash' }, claude(t.dir(COS), { DELIVERY_ROLE: COS })], { unit: cosUnit }) });
  assert.deepEqual([under.kind, under.instance, under.via], ['role', COS, 'its working directory']);
  // the working directory decides when it is a role folder: variables left over from whatever started the process do not
  const stale = SI.identify({ procs: inSession(t.dir('builder-1'), { env: vars }) });
  assert.deepEqual([stale.kind, stale.instance], ['role', 'builder-1']);
});

test('a role session\'s records are written under its marker\'s actor, not the one its process was started with (finding 7)', () => {
  const t = seatedTeam();
  // a builder's session whose process carries the Chief of Staff's actor: started by a command of the Chief of Staff
  const stale = SI.identify({ procs: inSession(t.dir('builder-1'), { env: { BEADS_ACTOR: 'dev@pc/chief-of-staff' } }) });
  assert.equal(SI.sessionActor(stale), 'dev@pc/builder-1');
  assert.equal(SI.whoOf(stale).actor, 'dev@pc/builder-1');
  assert.equal(require('./gate-context.js').whoAmI({ procs: inSession(t.dir('builder-1'), { env: { BEADS_ACTOR: 'dev@pc/chief-of-staff' } }), cwd: t.dir('builder-1'), env: { DELIVERY_NO_FRESH_ROOT: '1', BEADS_ACTOR: 'dev@pc/typed' } }).actor, 'dev@pc/builder-1');
  // a marker that names no actor: the one the session process was started with, never the command's
  const { actor, ...bare } = t.marker('builder-1');
  assert.equal(actor, 'dev@pc/builder-1');
  t.setMarker('builder-1', bare);
  assert.equal(SI.sessionActor(SI.identify({ procs: inSession(t.dir('builder-1'), { env: { BEADS_ACTOR: 'dev@pc/started' } }) })), 'dev@pc/started');
  assert.equal(SI.sessionActor(SI.identify({ procs: inSession(t.dir('builder-1')) })), null);
  // ... but not the background service's, for a session it hosts
  assert.equal(SI.sessionActor(SI.identify({ procs: hostedSession(t.dir('builder-1'), { env: { BEADS_ACTOR: 'dev@pc/chief-of-staff' } }) })), null);
});

test('a command left behind by what started it is not a run from outside: "none above" needs evidence of where the command came from (finding 3)', () => {
  const t = seatedTeam();
  const refused = (procs, re) => {
    const id = SI.identify({ procs });
    assert.deepEqual([id.kind, id.detached], ['unclear', true], JSON.stringify(id));
    assert.match(id.why, re);
    for (const o of [{}, { writes: true }]) assert.equal(SI.judge(id, os.tmpdir(), {}, o).refused, id.why);
  };
  const LEFT = /^no Claude Code process is above it, and it was not started from a terminal, by another account or by the service manager for a unit: .* is held by .* because what started it has gone \(a background subshell, nohup, disown, setsid\), while Claude Code sessions run on this machine\. A command left behind by a session is not a run from outside one$/;
  // ( cmd & ), nohup cmd &, disown: the shell has gone, the command keeps its session and has no parent but the service manager
  refused(leftBehind(), LEFT);
  // setsid: a session of its own
  refused(leftBehind({ setsid: true }), LEFT);
  // under this account's own manager (systemd --user), and with a shell of its own between
  const manager = { comm: 'systemd', argv: ['/usr/lib/systemd/systemd', '--user'], cgroup: '/user.slice/user-1000.slice/user@1000.service/init.scope', environ: {} };
  const session = [claude(t.dir('builder-1'), {}, { unit: 'delivery-role-builder-1-1797788864123.scope' })];
  refused(tree([{ comm: 'node', sid: 4000 }, manager], { others: session }), /it is held by the service manager \(process 4999\)/);
  refused(tree([{ comm: 'node' }, { comm: 'sh', sid: 4000 }, manager], { others: session }), /process 4999 \(sh\) above it is held by the service manager \(process 4998\)/);
  // moved out of a role session's unit into another cgroup of the account: no longer caught by the unit, caught here
  refused(tree([{ comm: 'node' }, manager], { unit: 'made-up.scope', others: session }), LEFT);
  // ... or into the cgroup of a service that runs (the watchdog's job): the service manager does not name it
  refused(tree([{ comm: 'node' }, manager], { unit: 'delivery-watchdog-0a1b2c3d.service', others: [...session, { comm: 'node', unit: 'delivery-watchdog-0a1b2c3d.service', started: true }] }), LEFT);
  // The mark systemd leaves on what it starts is the command's to give itself (`SYSTEMD_EXEC_PID=$BASHPID exec
  // node ...`, with the unit's INVOCATION_ID read from any of its processes): the service manager names another
  // process, or none, as the unit's main process, and its word is what counts
  const forged = { comm: 'node', environ: { SYSTEMD_EXEC_PID: '5000', INVOCATION_ID: '0123456789abcdef0123456789abcdef' } };
  refused(tree([forged, manager], { unit: 'delivery-watchdog-0a1b2c3d.service', others: session }), LEFT);
  refused(tree([forged, manager], { unit: 'run-u123.service', others: session }), LEFT);
  refused(tree([{ ...forged, environ: { SYSTEMD_EXEC_PID: '4999' } }, { comm: 'sh', environ: { SYSTEMD_EXEC_PID: '4999' } }, manager], { unit: 'made-up.service', others: session }), LEFT);
  // a stand-in that only carries the name claude, in another role's folder, is no session: the command under it is
  // left behind like any other, not that role's. A shell (exec -a claude sh), and node (exec -a claude node x.js)
  for (const standIn of [{ comm: 'sh', exe: '/usr/bin/dash', argv: ['claude', '-c', 'node x.js'] }, { comm: 'node', exe: '/usr/bin/node', argv: ['claude', '/tmp/x/stand-in.js'] }]) {
    refused(tree([{ comm: 'node' }, { ...standIn, cwd: t.dir(COS), sid: 4000 }, manager], { others: session }), LEFT);
  }
  // The shell Claude Code started it in still runs, under its session, and is no longer above the command: on any
  // machine, with a stand-in for another role above it or nothing
  const shell = { comm: 'bash', ppid: 6000, sid: 6001 };
  const WAS = 'it was started in the shell session of process 6001, a command of the Claude Code process 6000, and that process is not above it: it was detached from its session (a background subshell, nohup, disown)';
  for (const procs of [
    tree([{ comm: 'node', sid: 6001 }], { init: 'runit', others: [claude(t.dir('builder-1')), shell] }),
    tree([{ comm: 'node', sid: 6001 }, claude(t.dir(COS), {}, { comm: 'claude', exe: '/usr/bin/node', sid: 6001 })], { others: [claude(t.dir('builder-1')), shell] }),
  ]) {
    const live = SI.identify({ procs });
    assert.deepEqual([live.kind, live.detached, live.why], ['unclear', true, WAS]);
  }
  // a command of a session, in the shell that session started for it, is not that
  assert.equal(SI.identify({ procs: tree([{ comm: 'node', sid: 4999 }, { comm: 'bash' }, claude(t.dir('builder-1'))]) }).kind, 'role');

  // What is a run from outside any session, by the evidence:
  const none = (procs, what) => assert.deepEqual(SI.identify({ procs }), { kind: 'none' }, what);
  // a person's terminal (tmux, screen: the server is held by the service manager, the command has a terminal)
  none(tree([{ comm: 'node', tty: 34816 }, { comm: 'bash', tty: 34816 }, { comm: 'tmux: server' }], { others: session }), 'a terminal');
  // a service of another account brought it: sshd, cron, a login, a CI runner started as root
  none(tree([{ comm: 'node' }, { comm: 'bash' }, { comm: 'sshd-session', uid: 0 }, { comm: 'sshd', uid: 0 }], { others: session }), 'sshd');
  none(tree([{ comm: 'node' }, { comm: 'sh' }, { comm: 'cron', uid: 0 }], { others: session }), 'cron');
  // the service manager started the topmost process itself, for a unit, and says so: the watchdog's job (job.js
  // runs watchdog.js run, which runs upgrade-teams.js), a transient unit a person starts (systemd-run --user
  // --wait --pipe node upgrade-teams.js), a service of the machine that runs as this account
  none(tree([{ comm: 'node' }, { comm: 'node' }, { comm: 'node', started: true }, manager], { unit: 'delivery-watchdog-0a1b2c3d.service', others: session }), 'the watchdog job');
  none(tree([{ comm: 'node', started: true }, manager], { unit: 'run-u123.service', others: session }), 'a transient unit');
  none(tree([{ comm: 'node' }, { comm: 'runsvc.sh', started: true }], { unit: 'actions.runner.example.service', others: session }), 'a service of the machine run as this account');
  none(tree([{ comm: 'node' }, { comm: 'sh', started: true, control: true }, manager], { unit: 'backup.service', others: session }), 'a unit\'s control process (ExecStartPre, ExecStop)');
  assert.deepEqual(SI.origin(tree([{ comm: 'node', started: true }, manager], { unit: 'run-u123.service' }), { pid: 5000, tty: 0, sid: 5000, uid: 1000 }, [{ pid: 4999, comm: 'systemd' }, { pid: 1, comm: 'systemd' }]).how, 'unit');
  // the watchdog's unit still holds a session a wake started as a plain child (KillMode=process): the job is not refused for it
  none(tree([{ comm: 'node' }, { comm: 'node', started: true }, manager], { unit: 'delivery-watchdog-0a1b2c3d.service', others: [claude(t.dir('builder-1'), {}, { unit: 'delivery-watchdog-0a1b2c3d.service' })] }), 'a woken session in the job\'s unit');
  // no Claude Code session runs on the machine (CI, a plain server): a command left running by a shell that has gone
  none(leftBehind({ others: [] }), 'no session on the machine');
  none(leftBehind({ others: [{ comm: 'sh', exe: '/usr/bin/dash', argv: ['claude'] }] }), 'a shell named claude is no session');
  // a machine whose first process is not systemd marks nothing it starts, and macOS gives no session leader: nothing is concluded there
  none(leftBehind({ init: 'runit' }), 'not systemd');
  const mac = leftBehind({ init: 'launchd', platform: 'darwin' });
  none({ ...mac, read: (pid) => { const p = mac.read(pid); if (p) { delete p.sid; delete p.tty; delete p.uid; } return p; }, uid: undefined, all: undefined, unitPids: undefined }, 'macOS');

  // Where the service manager cannot be asked (no systemctl, no manager to reach), a real unit's start is not
  // refused for it: the mark systemd leaves on what it starts is taken instead (0.65.22 refused a real unit's start)
  none(tree([{ comm: 'node' }, { comm: 'node', started: true }, manager], { unit: 'delivery-watchdog-0a1b2c3d.service', others: session, ask: false }), 'the watchdog job, systemctl silent');
  none(tree([{ comm: 'node', started: true }, manager], { unit: 'run-u123.service', others: session, ask: false }), 'a transient unit, systemctl silent');
  // a systemd older than 248 gives no SYSTEMD_EXEC_PID: the unit's INVOCATION_ID, on the leader of a session of its own in a service
  const old = { comm: 'env', environ: { INVOCATION_ID: '0123456789abcdef0123456789abcdef' } };
  none(tree([{ comm: 'node' }, old, manager], { unit: 'delivery-watchdog-0a1b2c3d.service', others: session, ask: false }), 'an older systemd, systemctl silent');
  // ... which a command merely left behind does not pass there either: it inherited another process's number, or is
  // no leader, or is in no service, or its environment cannot be read
  refused(tree([{ comm: 'node', environ: { SYSTEMD_EXEC_PID: '4242', INVOCATION_ID: '0123456789abcdef0123456789abcdef' } }, manager], { unit: 'delivery-watchdog-0a1b2c3d.service', others: session, ask: false }), LEFT);
  refused(tree([{ comm: 'node', environ: { INVOCATION_ID: '0123456789abcdef0123456789abcdef' }, sid: 4000 }, manager], { unit: 'delivery-watchdog-0a1b2c3d.service', others: session, ask: false }), LEFT);
  refused(tree([{ comm: 'node', environ: { SYSTEMD_EXEC_PID: '5000' } }, manager], { unit: 'made-up.scope', others: session, ask: false }), LEFT);
  const hid = tree([{ comm: 'node' }, manager], { unit: 'run-u123.service', others: session, ask: false });
  refused({ ...hid, environ: (pid) => (pid === 5000 ? null : hid.environ(pid)) }, LEFT);
  // a plain Claude Code session above is a plain session, as before
  assert.equal(SI.identify({ procs: tree([{ comm: 'node' }, claude(os.tmpdir()), manager], { others: session }) }).kind, 'plain');
});

test('the role is the one the committed team.json gives the instance: a change to the working file nobody committed is not taken (finding 4)', () => {
  const git = (root, ...a) => spawnSync('git', ['-C', root, ...a], { encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  const teamFile = (t) => path.join(t.root, '.delivery', 'team', 'team.json');
  const edit = (t, fn) => { const team = JSON.parse(fs.readFileSync(teamFile(t), 'utf8')); fn(team); fs.writeFileSync(teamFile(t), JSON.stringify(team, null, 2)); };
  const t = seatedTeam('example', { commit: true });
  const builder = () => SI.identify({ procs: inSession(t.dir('builder-1')) });
  assert.deepEqual([builder().kind, builder().roleId], ['role', 'builder']);
  // a builder's shell rewrites the working team.json so that its instance is the Chief of Staff's, and its own marker
  const before = fs.readFileSync(teamFile(t), 'utf8');
  edit(t, (team) => { for (const r of team.roles) { if (r.id === 'builder') { r.instances = ['builder-9']; delete r.count; } if (r.id === COS) r.instances = [COS, 'builder-1']; } });
  t.setMarker('builder-1', { ...t.marker('builder-1'), role: COS });
  const swapped = builder();
  assert.equal(swapped.kind, 'unclear', JSON.stringify({ kind: swapped.kind, roleId: swapped.roleId }));
  assert.match(swapped.why, /is not that folder's own: the team\.json of .* says builder-1 is chief-of-staff, and the one it committed \(git HEAD\) says builder: a change of role nobody committed is not taken$/);
  // an instance the committed manifest does not have at all
  fs.writeFileSync(teamFile(t), before);
  t.setMarker('builder-1', { ...t.marker('builder-1'), role: 'builder' });
  edit(t, (team) => { team.roles.find((r) => r.id === COS).instances = [COS, 'deputy']; });
  fs.mkdirSync(path.join(t.teamDir, 'deputy'), { recursive: true });
  fs.writeFileSync(path.join(t.teamDir, 'deputy', '.delivery-role.json'), JSON.stringify({ instance: 'deputy', role: COS, project_root: t.root }));
  const added = SI.identify({ procs: inSession(path.join(t.teamDir, 'deputy')) });
  assert.equal(added.kind, 'unclear');
  assert.match(added.why, /names deputy, and the one it committed \(git HEAD\) does not: a role nobody committed is not taken\. Commit the manifest/);
  // committed, it is the team's
  assert.equal(git(t.root, 'commit', '-q', '-am', 'team: a deputy').status, 0);
  assert.deepEqual([SI.identify({ procs: inSession(path.join(t.teamDir, 'deputy')) }).roleId, builder().roleId], [COS, 'builder']);
  // another change to the manifest that leaves the instance's role alone is no disagreement
  edit(t, (team) => { team.note = 'not committed'; team.roles.find((r) => r.id === 'builder').model = 'haiku'; });
  assert.equal(builder().kind, 'role');
  // the command's own GIT_ variables do not point the read at another repository
  const other = seatedTeam('garden', { commit: true });
  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = path.join(other.root, '.git');
  try { assert.equal(SI.committedRole(t.root, 'deputy').roleId, COS); } finally { if (saved === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = saved; }

  // First setup is not refused: no git repository, a repository with no commit yet, a manifest nobody committed
  const plain = seatedTeam('fresh');
  assert.equal(SI.committedRole(plain.root, COS), null);
  assert.equal(SI.identify({ procs: inSession(plain.dir(COS)) }).kind, 'role', 'no repository');
  git(plain.root, 'init', '-q');
  assert.equal(SI.identify({ procs: inSession(plain.dir(COS)) }).kind, 'role', 'no commit yet');
  fs.writeFileSync(path.join(plain.root, 'README.md'), 'x\n');
  git(plain.root, 'add', 'README.md');
  assert.equal(git(plain.root, 'commit', '-q', '-m', 'first').status, 0);
  assert.equal(SI.committedRole(plain.root, COS), null);
  assert.equal(SI.identify({ procs: inSession(plain.dir(COS)) }).kind, 'role', 'a manifest nobody committed');
  // a project kept in a subdirectory of its repository is read from its own root
  const mono = fs.mkdtempSync(path.join(os.tmpdir(), 'mono-'));
  const sub = seatedTeam('inner', { base: path.join(mono, 'services') });
  git(mono, 'init', '-q'); git(mono, 'add', '-A');
  assert.equal(git(mono, 'commit', '-q', '-m', 'all').status, 0);
  assert.deepEqual(SI.committedRole(sub.root, COS), { roleId: COS });
  assert.deepEqual(SI.committedRole(sub.root, 'nobody'), { absent: true });
  // a committed manifest that does not parse is nothing to compare with
  const ok = (stdout) => ({ status: 0, stdout, stderr: '' });
  const answers = (show) => (root, args) => (args[0] === 'rev-parse' ? ok('abc\n') : args[0] === 'ls-tree' ? ok('.delivery/team/team.json\0') : show);
  assert.equal(SI.committedRole(t.root, COS, { git: answers(ok('not json')) }), null);
  assert.equal(SI.committedRole(t.root, COS, { git: answers(ok('[]')) }), null);
});

test('the committed team.json is read with a git this check takes from a fixed place, and a read that fails is refused, not passed (finding 4)', () => {
  const git = (root, ...a) => spawnSync('git', ['-C', root, ...a], { encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  const t = seatedTeam('example', { commit: true });
  const teamFile = path.join(t.root, '.delivery', 'team', 'team.json');
  const builder = () => SI.identify({ procs: inSession(t.dir('builder-1')) });
  // the builder's shell rewrites the working team.json and its own marker, as before ...
  const team = JSON.parse(fs.readFileSync(teamFile, 'utf8'));
  for (const r of team.roles) { if (r.id === 'builder') { r.instances = ['builder-9']; delete r.count; } if (r.id === COS) r.instances = [COS, 'builder-1']; }
  fs.writeFileSync(teamFile, JSON.stringify(team, null, 2));
  t.setMarker('builder-1', { ...t.marker('builder-1'), role: COS });
  // ... and puts a program called git first on its PATH that answers with the working file for the committed one
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-git-'));
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase "$*" in *rev-parse*) echo abc;; *ls-tree*) printf '.delivery/team/team.json\\0';; *) cat ${JSON.stringify(teamFile)};; esac\n`, { mode: 0o755 });
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
  process.env.PATH = `${bin}${path.delimiter}${saved.PATH}`;
  // ... and a HOME whose git configuration it wrote
  process.env.HOME = bin;
  try {
    assert.equal(spawnSync('git', ['show', 'HEAD:x'], { encoding: 'utf8' }).stdout, fs.readFileSync(teamFile, 'utf8'), 'the fake git is the one a PATH lookup finds');
    const swapped = builder();
    assert.equal(swapped.kind, 'unclear', JSON.stringify({ kind: swapped.kind, roleId: swapped.roleId }));
    assert.match(swapped.why, /and the one it committed \(git HEAD\) says builder: a change of role nobody committed is not taken$/);
    assert.deepEqual(SI.committedRole(t.root, 'builder-1'), { roleId: 'builder' });
  } finally { process.env.PATH = saved.PATH; if (saved.HOME === undefined) delete process.env.HOME; else process.env.HOME = saved.HOME; }
  // git is taken from the places a system keeps it, then from the session process's own PATH, never the command's
  assert.equal(SI.trustedGit('', { places: [] }), null);
  assert.equal(SI.trustedGit(`relative${path.delimiter}${bin}`, { places: [] }), path.join(bin, 'git'));
  assert.equal(SI.trustedGit(bin, { places: [path.join(t.base, 'no-git-here'), '/usr/bin/git'].filter((f) => f !== '/usr/bin/git' || fs.existsSync(f)) }), fs.existsSync('/usr/bin/git') ? '/usr/bin/git' : path.join(bin, 'git'));

  // A read that fails where a repository is: breaking the read is as cheap as the edit (a line in .git/config), so
  // the role is not taken. Before, any failure read as "nothing committed" and passed.
  const ok = (stdout) => ({ status: 0, stdout, stderr: '' });
  const fatal = (stderr, status = 128) => ({ status, stdout: '', stderr });
  const P = (re) => (r) => { assert.match(r.problem, re); };
  P(/^the team\.json .* committed cannot be read \(fatal: bad config line 9 in file \.git\/config\)$/)(SI.committedRole(t.root, 'builder-1', { git: () => fatal('fatal: bad config line 9 in file .git/config\n') }));
  P(/cannot be read \(spawnSync git ETIMEDOUT\)$/)(SI.committedRole(t.root, 'builder-1', { git: () => ({ status: null, stdout: '', stderr: 'spawnSync git ETIMEDOUT' }) }));
  P(/cannot be read \(git ended with status 2\)$/)(SI.committedRole(t.root, 'builder-1', { git: (root, a) => (a[0] === 'rev-parse' ? ok('abc\n') : fatal('', 2)) }));
  P(/cannot be read \(fatal: unable to read tree\)$/)(SI.committedRole(t.root, 'builder-1', { git: (root, a) => (a[0] === 'show' ? fatal('fatal: unable to read tree') : a[0] === 'ls-tree' ? ok('.delivery/team/team.json\0') : ok('abc\n')) }));
  fs.appendFileSync(path.join(t.root, '.git', 'config'), '\n[core\n');
  const broken = builder();
  assert.equal(broken.kind, 'unclear');
  assert.match(broken.why, /is not that folder's own: the team\.json .* committed cannot be read \(.*\), so that builder-1 is chief-of-staff there is not established$/);
  // What is nothing to compare with, and passes: no commit yet (git says so by its status), a manifest nobody
  // committed, a repository this account's git will not read because another account owns it
  assert.equal(SI.committedRole(t.root, COS, { git: (root, a) => (a[0] === 'rev-parse' ? { status: 1, stdout: '', stderr: '' } : ok('')) }), null);
  assert.equal(SI.committedRole(t.root, COS, { git: (root, a) => (a[0] === 'rev-parse' ? ok('abc\n') : ok('')) }), null);
  assert.equal(SI.committedRole(t.root, COS, { git: () => fatal('fatal: detected dubious ownership in repository at \'/srv/x\'\nTo add an exception for this directory, call:\n\n\tgit config --global --add safe.directory /srv/x\n') }), null);
});

test('a committed role is not passed over without a commit: an orphan checkout, a replace ref and a broken include are refused, and a first setup is not (second review, F4)', () => {
  const git = (root, ...a) => spawnSync('git', ['-C', root, ...a], { encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  const done = (r) => { assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const t = seatedTeam('example', { commit: true });
  const teamFile = path.join(t.root, '.delivery', 'team', 'team.json');
  const builder = () => SI.identify({ procs: inSession(t.dir('builder-1')) });
  const refused = (re, what) => { const id = builder(); assert.equal(id.kind, 'unclear', `${what}: ${JSON.stringify({ kind: id.kind, roleId: id.roleId })}`); assert.match(id.why, re, what); };
  const branch = done(git(t.root, 'symbolic-ref', 'HEAD'));
  const committed = done(git(t.root, 'rev-parse', 'HEAD:.delivery/team/team.json'));
  // a builder's shell rewrites the working team.json and its own marker: its instance is the Chief of Staff's
  const team = JSON.parse(fs.readFileSync(teamFile, 'utf8'));
  for (const r of team.roles) { if (r.id === 'builder') { r.instances = ['builder-9']; delete r.count; } if (r.id === COS) r.instances = [COS, 'builder-1']; }
  fs.writeFileSync(teamFile, JSON.stringify(team, null, 2));
  t.setMarker('builder-1', { ...t.marker('builder-1'), role: COS });
  const SWAP = /and the one it committed \(git HEAD\) says builder: a change of role nobody committed is not taken$/;
  refused(SWAP, 'the swap alone');

  // 1. HEAD pointed at a branch nobody committed to: the repository still has the project's history
  done(git(t.root, 'checkout', '-q', '--orphan', 'elsewhere'));
  assert.equal(git(t.root, 'rev-parse', '-q', '--verify', 'HEAD^{commit}').status, 1, 'git answers as it does for a repository with no commit');
  refused(/committed cannot be read \(HEAD names no commit, and the repository has refs such as refs\/heads\/[^ ]+: check out the branch the team is committed on\), so that builder-1 is chief-of-staff there is not established$/, 'orphan checkout');
  done(git(t.root, 'symbolic-ref', 'HEAD', 'refs/heads/never-made'));
  refused(/HEAD names no commit, and the repository has refs/, 'HEAD on a ref that does not exist');
  // ... a tag or a remote's branch is history too
  done(git(t.root, 'tag', 'kept', branch));
  done(git(t.root, 'update-ref', '-d', branch));
  refused(/has refs such as refs\/tags\/kept:/, 'the branch deleted, a tag left');
  done(git(t.root, 'update-ref', branch, 'kept'));
  done(git(t.root, 'tag', '-d', 'kept'));
  done(git(t.root, 'symbolic-ref', 'HEAD', branch));
  refused(SWAP, 'HEAD back on its branch');

  // 2. a replace ref puts the edited file in the committed one's place, with no commit
  const edited = done(git(t.root, 'hash-object', '-w', teamFile));
  done(git(t.root, 'replace', committed, edited));
  assert.equal(git(t.root, 'show', 'HEAD:.delivery/team/team.json').stdout, fs.readFileSync(teamFile, 'utf8'), 'a plain git now shows the edited file as committed');
  refused(SWAP, 'git replace');
  assert.deepEqual(SI.committedRole(t.root, 'builder-1'), { roleId: 'builder' });
  done(git(t.root, 'replace', '-d', committed));

  // 3. a read that fails is passed only for git's own refusal of a repository another account owns, as the first
  //    thing it says: not for those words in a path the session wrote
  const config = path.join(t.root, '.git', 'config');
  const clean = fs.readFileSync(config, 'utf8');
  const broken = (dir) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'x'), 'not a config line\n');
    fs.writeFileSync(config, `${clean}[include]\n\tpath = "${path.join(dir, 'x').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"\n`);
  };
  broken(path.join(t.base, 'safe.directory'));
  refused(/committed cannot be read \(fatal: bad config line 1 in file .*safe\.directory\/x\), so that builder-1 is chief-of-staff there is not established$/, 'an include path that holds "safe.directory"');
  broken(path.join(t.base, 'detected dubious ownership in repository at'));
  refused(/committed cannot be read \(fatal: bad config line 1 in file /, 'an include path that holds git\'s words');
  broken(path.join(t.base, 'a\nfatal: detected dubious ownership in repository at'));
  refused(/committed cannot be read \(fatal: bad config line 1 in file /, 'an include path that puts git\'s words at the start of a line');
  fs.writeFileSync(config, clean);
  refused(SWAP, 'the include removed');
  const fatal = (stderr) => ({ status: 128, stdout: '', stderr });
  const DUBIOUS = 'fatal: detected dubious ownership in repository at \'/srv/x\'\nTo add an exception for this directory, call:\n\n\tgit config --global --add safe.directory /srv/x\n';
  assert.equal(SI.committedRole(t.root, COS, { git: () => fatal(DUBIOUS) }), null);
  assert.match(SI.committedRole(t.root, COS, { git: () => fatal(`warning: something\n${DUBIOUS}`) }).problem, /cannot be read \(warning: something\)$/);
  assert.match(SI.committedRole(t.root, COS, { git: () => fatal('fatal: bad config line 1 in file /srv/safe.directory/x\n') }).problem, /cannot be read/);
  // the list of refs that cannot be read is a failed read too
  assert.match(SI.committedRole(t.root, COS, { git: (root, a) => (a[0] === 'rev-parse' ? { status: 1, stdout: '', stderr: '' } : fatal('fatal: bad ref')) }).problem, /cannot be read \(fatal: bad ref\)$/);
  // the read runs with replace refs off, and with none of the command's GIT_ variables
  const seen = [];
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'env-git-'));
  const out = path.join(bin, 'env.txt');
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nenv > ${JSON.stringify(out)}\nexit 1\n`, { mode: 0o755 });
  SI.gitRunner(path.join(bin, 'git'))(t.root, ['rev-parse']);
  for (const l of fs.readFileSync(out, 'utf8').split('\n')) if (/^GIT_/.test(l)) seen.push(l);
  assert.deepEqual(seen.sort(), ['GIT_NO_REPLACE_OBJECTS=1', 'GIT_OPTIONAL_LOCKS=0', 'GIT_TERMINAL_PROMPT=0']);

  // A genuine first setup still passes: a repository with no commit and no ref, with files staged or not
  const fresh = seatedTeam('fresh');
  done(git(fresh.root, 'init', '-q'));
  assert.equal(SI.committedRole(fresh.root, COS), null);
  done(git(fresh.root, 'add', '-A'));
  assert.equal(SI.committedRole(fresh.root, COS), null);
  assert.equal(SI.identify({ procs: inSession(fresh.dir(COS)) }).kind, 'role', 'no commit yet, files staged');
});

test('when the first git cannot read the repository the next is asked, and only one that is the administrator\'s own (second review, F5)', () => {
  const t = seatedTeam('example', { commit: true });
  const teamFile = path.join(t.root, '.delivery', 'team', 'team.json');
  const system = SI.trustedGit('');
  assert.ok(system, 'this host keeps a git in one of the fixed places');
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'gits-'));
  const log = path.join(bin, 'asked.txt');
  const asked = () => (fs.existsSync(log) ? [...new Set(fs.readFileSync(log, 'utf8').trim().split('\n'))] : []);
  const program = (name, body) => { const f = path.join(bin, name, 'git'); fs.mkdirSync(path.dirname(f)); fs.writeFileSync(f, `#!/bin/sh\necho ${name} >> ${JSON.stringify(log)}\n${body}\n`, { mode: 0o755 }); return f; };
  // a git too old for the repository's format, as the first of the fixed places
  const old = program('old', 'echo "fatal: unknown repository extension found: reftable" >&2; exit 128');
  const older = program('older', 'echo "fatal: Expected git repo version <= 1, found 2" >&2; exit 128');
  const OLD = /^the team\.json .* committed cannot be read \(fatal: unknown repository extension found: reftable\)$/;
  assert.match(SI.committedRole(t.root, 'builder-1', { places: [old] }).problem, OLD);
  assert.deepEqual(asked(), ['old']);
  // the next one reads it: its answer is the answer
  assert.deepEqual(SI.committedRole(t.root, 'builder-1', { places: [old, system], own: () => true }), { roleId: 'builder' });
  assert.deepEqual(SI.committedRole(t.root, 'nobody', { places: [old, older, system], own: () => true }), { absent: true });
  assert.deepEqual(asked(), ['old', 'older']);
  // none reads it: the problem is the first one's
  assert.match(SI.committedRole(t.root, 'builder-1', { places: [old, older], own: () => true }).problem, OLD);
  // a first git that reads it is the only one asked
  fs.rmSync(log);
  assert.deepEqual(SI.committedRole(t.root, 'builder-1', { places: [system, old], own: () => true }), { roleId: 'builder' });
  assert.deepEqual(asked(), []);

  // The swap, with the read broken for the first git and a program called git in a directory of the session's
  // PATH that the session's account can write: it answers with the working file, and it is not asked
  const team = JSON.parse(fs.readFileSync(teamFile, 'utf8'));
  for (const r of team.roles) { if (r.id === 'builder') { r.instances = ['builder-9']; delete r.count; } if (r.id === COS) r.instances = [COS, 'builder-1']; }
  fs.writeFileSync(teamFile, JSON.stringify(team, null, 2));
  const planted = program('planted', `case "$*" in *rev-parse*) echo abc;; *ls-tree*) printf '.delivery/team/team.json\\0';; *) cat ${JSON.stringify(teamFile)};; esac`);
  assert.deepEqual(SI.committedRole(t.root, 'builder-1', { git: SI.gitRunner(planted) }), { roleId: COS }, 'asked, the planted git says what the session wants');
  fs.rmSync(log);
  assert.equal(SI.administratorsOwn(planted), false);
  assert.match(SI.committedRole(t.root, 'builder-1', { places: [old], sessionPath: path.dirname(planted) }).problem, OLD);
  // ... and it is passed over for the administrator's git after it
  assert.deepEqual(SI.committedRole(t.root, 'builder-1', { places: [old, planted, system], own: (f) => f !== planted }), { roleId: 'builder' });
  assert.deepEqual(asked(), ['old']);
  // where no fixed place has a git, the first of the session's PATH is the one asked, as before
  assert.deepEqual(SI.committedRole(t.root, 'builder-1', { places: [], sessionPath: `${path.join(bin, 'none')}${path.delimiter}${path.dirname(system)}` }), { roleId: 'builder' });

  // each program once, in the order of the places and then the session's PATH
  fs.symlinkSync(old, path.join(bin, 'link-to-old'));
  assert.deepEqual(SI.trustedGits(`relative${path.delimiter}${path.dirname(older)}${path.delimiter}${path.dirname(old)}`, { places: [path.join(bin, 'none', 'git'), old, path.join(bin, 'link-to-old'), bin] }), [old, older]);
  assert.deepEqual(SI.trustedGits('', { places: [] }), []);
  assert.equal(SI.trustedGit(path.dirname(older), { places: [old] }), old);

  // the administrator's own: the file and every directory above it are root's, and nobody else can write them
  const tree = (over = {}) => (p) => ({ uid: 0, gid: 0, mode: 0o755, ...(over[p] || {}) });
  const real = fs.realpathSync(system);
  const dir = path.dirname(real);
  assert.equal(SI.administratorsOwn(system, { stat: tree() }), true);
  assert.equal(SI.administratorsOwn(system, { stat: tree({ [dir]: { mode: 0o775 } }) }), true, 'a directory root\'s group can write');
  assert.equal(SI.administratorsOwn(system, { stat: tree({ [real]: { uid: 1000 } }) }), false, 'the file is an account\'s');
  assert.equal(SI.administratorsOwn(system, { stat: tree({ [dir]: { uid: 1000 } }) }), false, 'its directory is an account\'s');
  assert.equal(SI.administratorsOwn(system, { stat: tree({ '/': { mode: 0o777 } }) }), false, 'a directory above anyone can write');
  assert.equal(SI.administratorsOwn(system, { stat: tree({ [dir]: { mode: 0o1777 } }) }), false, 'a shared temporary directory');
  assert.equal(SI.administratorsOwn(system, { stat: tree({ [dir]: { gid: 30000, mode: 0o775 } }) }), false, 'a directory another group can write');
  assert.equal(SI.administratorsOwn(system, { stat: () => { throw new Error('EACCES'); } }), false);
  assert.equal(SI.administratorsOwn(path.join(bin, 'none', 'git')), false);
});

test('a sandbox any session can make around a command is not a run from outside for a write (finding 5)', () => {
  const sealed = SI.identify({ procs: tree([{ comm: 'node' }, { comm: 'bash' }, { comm: 'bwrap' }], { sandbox: true }) });
  const H = /^whether a role session runs this command cannot be read \(process 1 here is bwrap, .*\), and this sandbox is one any session can make around a command, so it is not taken as a run from outside any role session \(a container that is itself a user namespace, such as rootless podman, Gitpod or unprivileged LXC, reads the same: a known gap, and there it runs from the Chief of Staff's own session\)$/;
  assert.match(SI.hidden(sealed), H);
  // a read takes it as from outside and is told why that is not established; a write is refused
  const read = SI.judge(sealed, os.tmpdir(), {});
  assert.deepEqual([read.outside, read.said, read.refused], [true, null, undefined]);
  assert.match(read.hidden, H);
  const write = SI.judge(sealed, os.tmpdir(), {}, { writes: true });
  assert.equal(write.outside, undefined);
  assert.match(write.refused, /so it is not taken as a run from outside any role session \(a container that is itself a user namespace, .* a known gap, and there it runs from the Chief of Staff's own session\)\. Run it outside the sandbox$/);
  // the same inside a user namespace that shows the machine's own processes
  assert.match(SI.judge(SI.identify({ procs: tree([{ comm: 'node' }, { comm: 'bash' }], { selfMade: true }) }), os.tmpdir(), {}, { writes: true }).refused, /cannot be read/);
  // a container the machine's administrator runs, a platform with no reader, and a run from outside are not such a sandbox
  for (const procs of [tree([{ comm: 'node' }, { comm: 'tini' }], { sandbox: true, selfMade: false }), SI.realProcs({ platform: 'win32' }), noSession()]) {
    const id = SI.identify({ procs });
    assert.equal(SI.hidden(id), null);
    assert.deepEqual(SI.judge(id, os.tmpdir(), {}, { writes: true }), { outside: true, said: null });
  }
  // a role session seen inside the sandbox (a test's stand-in session) is that role, for reads and writes
  const t = seatedTeam();
  const role = SI.identify({ procs: tree([{ comm: 'node' }, claude(t.dir(COS)), { comm: 'bwrap' }], { sandbox: true }) });
  assert.equal(SI.judge(role, os.tmpdir(), {}, { writes: true }).role.instance, COS);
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
  const proc = (pid, ppid, comm, { exe, cmd = [comm], cwd = '/', environ = {}, cgroup = '0::/user.slice/session-1.scope', sid = pid, tty = 0, uid = null } = {}) => {
    const d = path.join(root, String(pid));
    fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, 'stat'), `${pid} (${comm}) S ${ppid} ${pid} ${sid} ${tty} -1 4194560 100 0 0 0 1 1 0 0 20 0 1 0 100 1000 100 18446744073709551615\n`);
    if (uid !== null) fs.writeFileSync(path.join(d, 'status'), `Name:\t${comm}\nUmask:\t0002\nState:\tS (sleeping)\nPid:\t${pid}\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\nGid:\t${uid}\t${uid}\t${uid}\t${uid}\n`);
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
  assert.deepEqual(procs.read(800), { pid: 800, ppid: 700, comm: 'we) (ird) sh', exe: '/usr/bin/bash', argv: ['we) (ird) sh'], cwd: '/', sid: 800, tty: 0, uid: null });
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
  // The shell session, the terminal and the account of a process, and the service manager's word on a unit, are
  // read for a command with nothing above it: left behind by a shell that has gone, it is no run from outside
  // while a Claude Code process runs here (700 does), whatever mark it gives itself
  const WATCHDOG = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/delivery-watchdog-0a1b2c3d.service';
  const asked = [];
  const show = (main) => (unit, o) => { asked.push([unit, o.user, o.uid]); return `MainPID=${main}\nControlPID=0\n`; };
  const linux = (pid, systemctl) => SI.linuxProcs({ pid, root, myUid: () => 1000, systemctl });
  proc(1001, 1, 'systemd', { exe: '/usr/lib/systemd/systemd', cmd: ['/usr/lib/systemd/systemd', '--user'], cgroup: '0::/user.slice/user-1000.slice/user@1000.service/init.scope', uid: 1000 });
  proc(1100, 1001, 'node', { exe: '/usr/bin/node', sid: 1090, uid: 1000, environ: { SYSTEMD_EXEC_PID: '1100' }, cgroup: WATCHDOG });
  assert.deepEqual(linux(1100).read(1100), { pid: 1100, ppid: 1001, comm: 'node', exe: '/usr/bin/node', argv: ['node'], cwd: '/', sid: 1090, tty: 0, uid: 1000 });
  assert.deepEqual(linux(1100).all().sort((a, b) => a - b), [1, 700, 800, 900, 950, 960, 1001, 1100]);
  const left = SI.identify({ procs: linux(1100, show(1234)) });
  assert.deepEqual([left.kind, left.detached], ['unclear', true]);
  assert.match(left.why, /^no Claude Code process is above it, .*: it is held by the service manager \(process 1001\) because what started it has gone/);
  assert.deepEqual(asked, [['delivery-watchdog-0a1b2c3d.service', true, 1000]], 'the user manager is asked, as this account');
  // the unit's own main process, by the service manager's word: a run from outside
  assert.deepEqual(SI.identify({ procs: linux(1100, show(1100)) }), { kind: 'none' });
  // a control process of the unit; an answer asked once per unit
  const once = linux(1100, (unit, o) => { asked.push([unit, o.user, o.uid]); return 'MainPID=0\nControlPID=1100\n'; });
  assert.deepEqual([once.unitPids('x.service', { user: true }), once.unitPids('x.service', { user: true }), asked.length], [{ main: 0, control: 1100 }, { main: 0, control: 1100 }, 3]);
  // the service manager cannot be asked (no systemctl, no manager to reach, an answer that is not one): null, and
  // the mark systemd leaves is taken, so a real unit is not refused for it
  for (const systemctl of [null, () => { throw new Error('Failed to connect to bus'); }, () => 'garbage', () => 'MainPID=1100\n']) {
    assert.equal(linux(1100, systemctl).unitPids('delivery-watchdog-0a1b2c3d.service', { user: true }), null);
    assert.deepEqual(SI.identify({ procs: linux(1100, systemctl) }), { kind: 'none' });
  }
  assert.equal(linux(1100, show(1100)).unitPids('bad name; rm -rf.service', { user: true }), null, 'a name that is no unit name is not passed on');
  // a terminal, and another account above
  proc(1200, 1001, 'bash', { exe: '/usr/bin/bash', tty: 34816, uid: 1000 });
  proc(1201, 1200, 'node', { exe: '/usr/bin/node', sid: 1200, tty: 34816, uid: 1000 });
  assert.deepEqual(SI.identify({ procs: linux(1201, show(0)) }), { kind: 'none' });
  proc(1300, 1, 'cron', { exe: '/usr/sbin/cron', uid: 0 });
  proc(1301, 1300, 'node', { exe: '/usr/bin/node', uid: 1000 });
  assert.deepEqual(SI.identify({ procs: linux(1301, show(0)) }), { kind: 'none' });
  // A role session's unit: its own start (the unit's main process, and the script the project's launcher runs as
  // its child), and a command a session left behind in the unit. Second review of 0.65.24: the start was let
  // through only on the service manager's answer, so one systemctl call that failed, was slow or answered 0
  // refused it and the unit restarted without end. Where the manager cannot be asked or names no main process
  // yet, the mark systemd leaves on what it starts is taken; a main process it does name still decides.
  const COS_UNIT = 'delivery-role-chief-of-staff-0a1b2c3d.service';
  const COS_CG = `0::/user.slice/user-1000.slice/user@1000.service/app.slice/${COS_UNIT}`;
  proc(1400, 1001, 'node', { exe: '/usr/bin/node', uid: 1000, environ: { SYSTEMD_EXEC_PID: '1400' }, cgroup: COS_CG });
  proc(1401, 1400, 'node', { exe: '/usr/bin/node', sid: 1400, uid: 1000, environ: { SYSTEMD_EXEC_PID: '1400' }, cgroup: COS_CG });
  // left in the unit by a session that has gone on: with the mark it inherited, and having given itself its own
  proc(1402, 1001, 'node', { exe: '/usr/bin/node', uid: 1000, environ: { SYSTEMD_EXEC_PID: '1400' }, cgroup: COS_CG });
  proc(1403, 1001, 'node', { exe: '/usr/bin/node', uid: 1000, environ: { SYSTEMD_EXEC_PID: '1403' }, cgroup: COS_CG });
  const started = (pid, systemctl) => { const P = linux(pid, systemctl); const id = SI.identify({ procs: P }); return [id.kind, SI.unitStarted(P, id.pids, id.unit || COS_UNIT)]; };
  const fails = () => { throw new Error('Failed to connect to bus'); };
  const slow = () => { throw Object.assign(new Error('spawnSync /usr/bin/systemctl ETIMEDOUT'), { code: 'ETIMEDOUT' }); };
  for (const [what, systemctl] of [['answers', show(1400)], ['fails', fails], ['is slow', slow], ['answers 0', show(0)], ['is not there', null], ['gives no answer', () => 'garbage']]) {
    for (const pid of [1400, 1401]) assert.deepEqual(started(pid, systemctl), ['unclear', true], `the unit's start ${pid}, systemctl ${what}`);
    assert.deepEqual(started(1402, systemctl), ['unclear', false], `left in the unit, systemctl ${what}`);
  }
  // a main process the manager names that is not above the command refuses, mark or no mark
  for (const pid of [1400, 1401, 1403]) assert.deepEqual(started(pid, show(1234)), ['unclear', false], `${pid}, another main process`);
  assert.deepEqual(started(1403, show(1400)), ['unclear', false], 'a mark a left-behind command gives itself, where the manager answers');
  // where the manager cannot be asked that mark is all there is, and it passes: said in the library, and no more
  // than a role session has (it may start its own instance)
  assert.deepEqual(started(1403, fails), ['unclear', true]);
  // the unit asked about must be the one the topmost process is in, and the processes must be readable
  assert.equal(SI.unitStarted(linux(1401, show(1400)), [1401, 1400, 1001, 1], 'delivery-role-builder-1-0a1b2c3d.service'), false);
  assert.equal(SI.unitStarted(linux(1401, show(1400)), [1401, 4242, 1], COS_UNIT), false);
  assert.equal(SI.unitStarted(linux(1401, show(1400)), undefined, COS_UNIT), false);
  for (const p of [1001, 1100, 1200, 1201, 1300, 1301, 1400, 1401, 1402, 1403]) fs.rmSync(path.join(root, String(p)), { recursive: true });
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

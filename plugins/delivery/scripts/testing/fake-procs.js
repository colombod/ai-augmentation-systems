// scripts/testing/fake-procs.js — a process tree for tests of lib/session-identity.js, given in code. Never used in
// production: a command line cannot reach it.
//   tree([...], opts)  the processes from this command upwards: [{ comm, exe, argv, cwd, environ, cgroup, unit,
//                      sid, tty, uid, started, control }, ...]; the first is the command itself. Above the last
//                      comes process 1 (opts.init, 'systemd'), or with opts.sandbox the last one IS process 1 (a
//                      sandbox's own first process, bwrap), in a user namespace of the caller's making
//                      (opts.selfMade false: a container an administrator runs). Each process is the leader of
//                      its own session, has no terminal and runs as account 1000 unless it says otherwise (sid,
//                      tty, uid).
//                      started: true marks the process the service manager started for its unit: the manager
//                      names it as that unit's main process (control: true, as its control process), and it
//                      carries the mark systemd leaves (SYSTEMD_EXEC_PID is its own number). A process that only
//                      gives itself that mark (environ: { SYSTEMD_EXEC_PID: <its number> }) is not named.
//                      opts.ask false: the service manager cannot be asked (no systemctl, no manager to reach).
//                      opts.others: processes elsewhere on the machine, not above the command (a Claude Code
//                      session in another unit), each a child of process 1.
//   inSession(dir, o)  a command a Claude Code session started in dir runs: node <- bash <- claude (cwd dir).
//                      o.env: the session process's own environment; o.cmdCwd: the command's directory;
//                      o.unit: the systemd unit they all run in; o.between: extra processes between them
//   hostedSession(dir, o) a command of a session Claude Code's background service hosts: node <- bash <- claude
//                      bg-spare (cwd dir) <- claude bg-pty-host <- claude daemon run, all with the service's
//                      environment (o.env) and in the unit it was started in (o.unit)
//   noSession()        a command no session runs, on a machine with no Claude Code process: node <- bash <- systemd
//   leftBehind(o)      a command whose starter has gone: node alone under the service manager, in the session
//                      of a shell that no longer runs (o.setsid: in a session of its own), with a Claude Code
//                      session running elsewhere on the machine (o.others: [] for a machine with none)
//   claude(dir, env)   one Claude Code process, for a tree of your own
//   spawnInSession(dir, file, args, opts)   for code a test runs in a child process, whose processes are read for
//                      real: runs file as a command of a stand-in Claude Code session started in dir. The stand-in
//                      is node running a file named claude-code/cli.js, in dir, with opts.env as its environment:
//                      the shape an npm install of Claude Code has, which lib/session-identity.js takes for a
//                      session (a shell or node only given the name claude is not one). opts.cmdCwd: the
//                      command's own directory (default dir). It is what the header of lib/session-identity.js
//                      says the check does not stop: a program made to pass for Claude Code. Under a caller's own
//                      session it is a second role folder (unclear), so it gives a live session nothing while
//                      that session is above it.
//   startInSession(...) the same, not waited for (child_process.spawn)
const fs = require('fs');
const os = require('os');
const path = require('path');

function tree(list, { init = 'systemd', sandbox = false, platform = 'linux', unit = null, selfMade = sandbox, others = [], account = 1000, ask = true } = {}) {
  const cg = (u) => (u ? `/user.slice/user-1000.slice/user@1000.service/app.slice/${u}` : '/user.slice/user-1000.slice/session-1.scope');
  const table = new Map();
  const first = 5000;
  const put = (pid, ppid, p) => table.set(pid, { pid, ppid, comm: p.comm || 'bash', exe: p.exe === undefined ? `/usr/bin/${p.comm || 'bash'}` : p.exe, argv: p.argv || [p.comm || 'bash'], cwd: p.cwd === undefined ? '/' : p.cwd,
    environ: p.environ === undefined ? (p.started ? { SYSTEMD_EXEC_PID: String(pid), INVOCATION_ID: '0123456789abcdef0123456789abcdef' } : {}) : p.environ, cgroup: p.cgroup !== undefined ? p.cgroup : cg(p.unit === undefined ? unit : p.unit),
    sid: p.sid === undefined ? pid : p.sid, tty: p.tty === undefined ? 0 : p.tty, uid: p.uid === undefined ? account : p.uid, started: Boolean(p.started), control: Boolean(p.control) });
  list.forEach((p, i) => {
    const last = i === list.length - 1;
    const pid = sandbox && last ? 1 : first - i;
    const ppid = last ? (sandbox ? 0 : 1) : (sandbox && i === list.length - 2 ? 1 : first - i - 1);
    put(pid, ppid, p);
  });
  if (!sandbox) put(1, 0, { comm: init, exe: `/usr/lib/systemd/${init}`, argv: [init], cwd: '/', environ: {}, cgroup: '/init.scope', uid: 0 });
  others.forEach((p, i) => put(6000 + i, p.ppid === undefined ? 1 : p.ppid, p));
  const unitOf = (p) => String(p.cgroup || '').split('/').pop();
  return {
    platform,
    self: sandbox && list.length === 1 ? 1 : first,
    read: (pid) => { const p = table.get(pid); return p ? { pid: p.pid, ppid: p.ppid, comm: p.comm, exe: p.exe, argv: p.argv, cwd: p.cwd, sid: p.sid, tty: p.tty, uid: p.uid } : null; },
    environ: (pid) => { const p = table.get(pid); return p ? p.environ : null; },
    cgroup: (pid) => { const p = table.get(pid); return p ? p.cgroup : null; },
    // as the Linux reader says it: by the process namespace, never by the name of process 1
    firstIsHost: () => !sandbox,
    ownUserNs: () => selfMade,
    uid: () => account,
    all: () => [...table.keys()],
    // the service manager's own word: the processes it started for the unit, whatever a process says of itself
    unitPids: (u) => {
      if (!ask) return null;
      const of = [...table.values()].filter((p) => p.started && unitOf(p) === u);
      return { main: (of.find((p) => !p.control) || { pid: 0 }).pid, control: (of.find((p) => p.control) || { pid: 0 }).pid };
    },
  };
}
// as a native install shows once the session re-executed itself: the versioned file, named by its version
const claude = (dir, environ = {}, more = {}) => ({ comm: '2.1.353', exe: '/opt/claude/versions/2.1.353', argv: ['claude'], cwd: dir, environ, ...more });
const inSession = (dir, { env = {}, cmdCwd = dir, unit = null, between = [], ...opts } = {}) => tree([{ comm: 'node', cwd: cmdCwd }, { comm: 'bash', cwd: cmdCwd }, ...between, claude(dir, env)], { unit, ...opts });
// Claude Code's background service and a session it hosts, as read on a host (claude 2.1.355): the session is
// `claude bg-spare`, with a terminal of its own, under `claude bg-pty-host`, under `claude daemon run`, which the
// service manager holds since the session that started it went on
const hostedSession = (dir, { env = {}, cmdCwd = dir, unit = null, ...opts } = {}) => tree([
  { comm: 'node', cwd: cmdCwd }, { comm: 'bash', cwd: cmdCwd },
  claude(dir, { ...env, CLAUDE_CODE_SESSION_KIND: 'bg' }, { argv: ['claude', 'bg-spare', '--bg-spare', '/tmp/cc-daemon-1000/x/spare/1.claim.sock'], tty: 34817 }),
  claude('/tmp/cc-daemon-1000/x/spare', { ...env, CLAUDE_CODE_SESSION_KIND: 'bg' }, { argv: ['claude bg-pty-host --bg-pty-host /tmp/cc-daemon-1000/x/spare/1.pty.sock 200 50 -- /opt/claude/versions/2.1.353 --bg-spare /tmp/cc-daemon-1000/x/spare/1.claim.sock'] }),
  claude('/srv/dev', env, { comm: 'claude', argv: ['/srv/dev/.local/bin/claude', 'daemon', 'run', '--origin', 'transient'] }),
], { unit, ...opts });
// on a machine where no Claude Code process runs at all (a tree that puts one elsewhere, opts.others, must also
// say where the command came from: a terminal, another account, a unit's main process)
const noSession = (opts = {}) => tree([{ comm: 'node' }, { comm: 'bash' }], opts);
// the shell that started it (4000) has gone: nothing in the table has that number
const leftBehind = ({ setsid = false, others = [claude('/srv/elsewhere', {}, { unit: 'claude-daemon.scope' })], ...opts } = {}) => tree([{ comm: 'node', ...(setsid ? {} : { sid: 4000 }) }], { others, ...opts });

// The stand-in session's program: runs the command it is given, in the directory it is given, and ends with its
// status. Written once per process under a directory named claude-code, removed when the process ends.
let standIn = null;
function standInFile() {
  if (standIn && fs.existsSync(standIn)) return standIn;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stand-in-session-'));
  fs.mkdirSync(path.join(dir, 'claude-code'));
  standIn = path.join(dir, 'claude-code', 'cli.js');
  fs.writeFileSync(standIn, [
    '// a stand-in for a Claude Code session, for tests (scripts/testing/fake-procs.js): runs one command and ends with its status',
    "const [cwd, file, ...args] = process.argv.slice(2);",
    "const r = require('child_process').spawnSync(file, args, { cwd, stdio: 'inherit' });",
    'if (r.error) { process.stderr.write(`stand-in session: ${r.error.message}\\n`); process.exit(97); }',
    'process.exit(r.status === null ? 1 : r.status);',
    ''].join('\n'));
  process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (err) { /* best effort */ } });
  return standIn;
}
const sessionArgv = (cmdCwd, file, args) => [standInFile(), cmdCwd, file, ...args];
function spawnInSession(dir, file, args = [], { cmdCwd = dir, ...opts } = {}) {
  return require('child_process').spawnSync(process.execPath, sessionArgv(cmdCwd, file, args), { encoding: 'utf8', ...opts, cwd: dir });
}
// the same, started and not waited for (child_process.spawn)
function startInSession(dir, file, args = [], { cmdCwd = dir, ...opts } = {}) {
  return require('child_process').spawn(process.execPath, sessionArgv(cmdCwd, file, args), { ...opts, cwd: dir });
}

module.exports = { tree, inSession, hostedSession, noSession, leftBehind, claude, spawnInSession, startInSession, standInFile };

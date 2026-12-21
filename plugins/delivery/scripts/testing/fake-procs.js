// scripts/testing/fake-procs.js — a process tree for tests of lib/session-identity.js, given in code. Never used in
// production: a command line cannot reach it.
//   tree([...], opts)  the processes from this command upwards: [{ comm, exe, argv, cwd, environ, cgroup }, ...];
//                      the first is the command itself. Above the last comes process 1 (opts.init, 'systemd'), or
//                      with opts.sandbox the last one IS process 1 (a sandbox's own first process, bwrap), in a
//                      user namespace of the caller's making (opts.selfMade false: a container an administrator runs).
//   inSession(dir, o)  a command a Claude Code session started in dir runs: node <- bash <- claude (cwd dir).
//                      o.env: the session process's own environment; o.cmdCwd: the command's directory;
//                      o.unit: the systemd unit they all run in; o.between: extra processes between them
//   noSession()        a command no session runs: node <- bash <- systemd
//   claude(dir, env)   one Claude Code process, for a tree of your own
function tree(list, { init = 'systemd', sandbox = false, platform = 'linux', unit = null, selfMade = sandbox } = {}) {
  const cg = (u) => (u ? `/user.slice/user-1000.slice/user@1000.service/app.slice/${u}` : '/user.slice/user-1000.slice/session-1.scope');
  const table = new Map();
  const first = 5000;
  list.forEach((p, i) => {
    const last = i === list.length - 1;
    const pid = sandbox && last ? 1 : first - i;
    const ppid = last ? (sandbox ? 0 : 1) : (sandbox && i === list.length - 2 ? 1 : first - i - 1);
    table.set(pid, { pid, ppid, comm: p.comm || 'bash', exe: p.exe === undefined ? `/usr/bin/${p.comm || 'bash'}` : p.exe, argv: p.argv || [p.comm || 'bash'], cwd: p.cwd === undefined ? '/' : p.cwd, environ: p.environ === undefined ? {} : p.environ, cgroup: cg(p.unit === undefined ? unit : p.unit) });
  });
  if (!sandbox) table.set(1, { pid: 1, ppid: 0, comm: init, exe: `/usr/lib/systemd/${init}`, argv: [init], cwd: '/', environ: {}, cgroup: '/init.scope' });
  return {
    platform,
    self: sandbox && list.length === 1 ? 1 : first,
    read: (pid) => { const p = table.get(pid); return p ? { pid: p.pid, ppid: p.ppid, comm: p.comm, exe: p.exe, argv: p.argv, cwd: p.cwd } : null; },
    environ: (pid) => { const p = table.get(pid); return p ? p.environ : null; },
    cgroup: (pid) => { const p = table.get(pid); return p ? p.cgroup : null; },
    // as the Linux reader says it: by the process namespace, never by the name of process 1
    firstIsHost: () => !sandbox,
    ownUserNs: () => selfMade,
  };
}
// as a native install shows once the session re-executed itself: the versioned file, named by its version
const claude = (dir, environ = {}, more = {}) => ({ comm: '2.1.353', exe: '/opt/claude/versions/2.1.353', argv: ['claude'], cwd: dir, environ, ...more });
const inSession = (dir, { env = {}, cmdCwd = dir, unit = null, between = [], ...opts } = {}) => tree([{ comm: 'node', cwd: cmdCwd }, { comm: 'bash', cwd: cmdCwd }, ...between, claude(dir, env)], { unit, ...opts });
const noSession = (opts = {}) => tree([{ comm: 'node' }, { comm: 'bash' }], opts);

module.exports = { tree, inSession, noSession, claude };

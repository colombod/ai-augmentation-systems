// scripts/lib/session-identity.js — which role session runs this command, read from what a command line cannot
// change: the processes above it.
//
// Why: a command's environment and working directory are the caller's to set. `DELIVERY_ROLE_DIR= node
// watchdog.js install`, typed after `cd <another team's chief-of-staff folder>`, was that team's Chief of Staff to a
// check that read the role from them (third review of 0.65.22). A role session is a Claude Code process started in
// a role folder, and every command the session runs is a descendant of that process. So the role is read from the
// Claude Code processes above this one:
//   - each process above this one is read (Linux: /proc/<pid>/stat, status, exe, cmdline, cwd, environ; macOS: ps
//     and lsof), up to process 1. More than 64 of them is refused, not taken as "none above";
//   - one that is Claude Code (isSession below: by the program it runs, not only by the name it gives itself) says
//     which role it is by one thing, the role marker in or above its own working directory. The environment and
//     directory of this command, and of the shells between, say nothing;
//   - the role variables in a session process's own environment never give it a role. In 0.65.22 and 0.65.23 a
//     session in no role folder acted for the folder those variables named; Claude Code's background service
//     keeps the environment of the session that first started it and hands it to every session it hosts, in any
//     project, so every such session was the role that happened to start the service. Now: a session in no role
//     folder that the background service hosts is a plain session; one nothing hosts, started with a role's
//     variables and with no session in a role folder above it, was started from a role session's command and is
//     no longer under it, and is refused (unclear);
//   - Claude Code's background service and the process it holds a session's terminal in (`claude daemon run`,
//     `claude bg-pty-host`) are no sessions and say nothing. A session under them is hosted: its environment and
//     its cgroup are the service's, so neither is compared with its role;
//   - every Claude Code process above this command that runs in a role folder must run in the same one. A stand-in
//     the caller starts in another role folder is below the caller's own session, so the two disagree and nothing
//     is granted;
//   - the marker must be that folder's own: its instance is in its project's team.json with the same role the
//     committed team.json (git HEAD) gives it, the folder is named for it and is where that project keeps it
//     (<project>-team/<instance>, the folder prepare-role.js --team-dir recorded in the roster when it made it, or
//     the role_dir the session registered from), and inside a
//     unit the plugin wrote, the role the unit started the process as (DELIVERY_ROLE in the process's own
//     environment, and the instance in the unit's name) is the marker's instance. A marker a session rewrote in
//     its own folder fails one of these.
// identify() -> { kind, ... }:
//   role     a role session runs this command: { instance, roleId, roleDir, projectRoot, team, marker, pid, env,
//            hosted? } (env: the session process's own environment, null where it cannot be read; hosted: the
//            background service holds the session, so that environment is the service's)
//   plain    a Claude Code session that is no role session runs it: { pid, hosted?, unit? } (hosted with unit: the
//            background service that holds it runs inside that role session's unit; see hidden below)
//   none     no Claude Code process is above it, the processes were read up to this machine's first process, and
//            the command was not left behind by a process that has gone (below)
//   unknown  whether a session is above cannot be read: { why, selfMade? } (no /proc, a platform with no reader, or
//            a sandbox or container whose first process is not the machine's: what is above it cannot be seen;
//            selfMade: the sandbox is a user namespace, which any session can make around a command)
//   unclear  a session is above, or this command runs in a role session's unit, or it was left behind by what
//            started it, and which role it is cannot be established: { why, detached? }. Nothing that needs a role
//            is granted, and it is not a run from outside.
//
// A command left behind by what started it (Linux with systemd; origin and cutFromSession below). `( cmd & )`,
// `nohup cmd &`, `disown` and `setsid cmd` leave the command running after the shell that started it has gone:
// its parent is then the service manager, and no session is above it. Such a command read as run from outside
// any session, which is what installs and upgrades trust. "None above" is now taken only with evidence of where
// the command came from, read from the topmost process above it (the one the service manager holds):
//   - a terminal: the command has a controlling terminal (a command Claude Code runs has none);
//   - another account: the topmost process runs as another account (sshd, cron, a login, a runner started as root);
//   - a unit: the service manager started the topmost process itself. It is asked (systemctl show, from a fixed
//     place, never the command's PATH or runtime directory) and must name that process as the main or control
//     process of the service the process's cgroup names: the watchdog's job, a timer's service, a transient unit
//     (`systemd-run --user --wait --pipe ...`). SYSTEMD_EXEC_PID in the process's environment is not taken for it
//     (a command sets it: `SYSTEMD_EXEC_PID=$BASHPID exec node ...`), except where the service manager cannot be
//     asked at all, so that a real unit is never refused for a missing or silent systemctl;
//   - none of these: the topmost process is this account's own and is only held by the service manager because
//     what started it has gone. It is refused (unclear, detached) when a Claude Code process runs on this machine,
//     and read as before when none does (a CI machine, a server with no sessions).
// And for every command, with a session above or not: when the shell session it was started in (its session
// leader) still runs under a Claude Code process that is not above the command, it was detached from that session
// and is refused.
//
// What this is, and is not. It is a check against mistakes and against the cheap ways round a refusal. It is not a
// boundary between processes of one account, and cannot be made one from inside that account. A session that can
// run any command as the owner's user can still:
//   - write the same files itself, load code into node (NODE_OPTIONS), or put its own programs first on PATH;
//   - start a process the service manager starts for it (systemd-run --user, a unit file, a timer), which is then
//     a unit's main process like any other, or hand a command to cron or at;
//   - give a command a terminal (script, tmux);
//   - start a new Claude Code session: in a role folder it is that role's session, whoever started it; through
//     the background service (claude --bg) it is no descendant of its starter;
//   - run a program that passes for Claude Code: a copy of any program saved under the name claude, or node with
//     the title claude (`exec -a claude node` does not pass: the kernel's name for it stays node). Left behind in
//     a role folder, such a process is that role's session to this check, as a real session started there is;
//   - move its process to another cgroup of the account, or make a cgroup with a unit's name, which takes it out
//     of the unit checks below (what is left is then read by the rules above);
//   - commit a change to team.json: the committed manifest is a record in the project's history, not a lock.
// Those are for the session's permission rules and the owner's review of the history to refuse or
// catch, not for this check. DELIVERY_ROLE_DROPPED is a convenience too: the step it is set on can unset it.
//
// procs (tests give a fake; scripts/testing/fake-procs.js): { platform, self, read(pid) -> { ppid, comm, exe,
// argv, cwd, sid?, tty?, uid? } | null, environ(pid) -> object | null, cgroup(pid) -> string | null, unsupported?:
// why, firstIsHost?() -> whether process 1 is the machine's first (left out: by its name), ownUserNs?(), uid?() ->
// this account's number, all?() -> the numbers of every process on the machine, unitPids?(unit, { user }) -> the
// { main, control } processes the service manager names for a service, or null when it cannot be asked }.
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_DEPTH = 64;
const MARKER = '.delivery-role.json';
// the first process of a machine, as the kernel names it: reaching it means every process above was read
const HOST_INITS = new Set(['systemd', 'init', 'launchd', 'runit', 'runit-init', 's6-svscan', 'openrc-init', 'dinit', 'busybox']);
// the units a role session runs in (host-manager.js roleUnitName, lib/team-revive.js scopedCommand, lib/host-manager.js UNIT)
const SESSION_UNIT = /^(?:delivery-role-[A-Za-z0-9_.-]+\.(?:service|scope)|delivery-host-manager\.service)$/;
const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// whether a role session's unit is the one of this instance: delivery-role-<instance>-<8 hex>.service,
// delivery-role-<instance>-<milliseconds>.scope, or the host manager's own
const unitIsFor = (unit, instance, roleId) => {
  if (unit === 'delivery-host-manager.service') return roleId === 'host-manager';
  const part = String(instance || '').replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 64);
  return unit.startsWith(`delivery-role-${part}-`) && /^(?:[0-9a-f]{8}\.service|\d+\.scope)$/.test(unit.slice(`delivery-role-${part}-`.length));
};

const base = (p) => String(p || '').split(/[\\/]/).pop();
const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };

// A Claude Code process: one that runs under a name Claude Code runs under (the `claude` program of a native
// install, a link, the VS Code extension's or the SDK's copy; a native install's versioned file,
// .../claude/versions/<version>, which is what the kernel shows once the session re-executes itself; the title
// `claude` a node install gives itself; node running the package's cli.js), AND whose program file can be Claude
// Code's: the file is named for claude (or is a native install's versioned file), or it is node or bun running
// Claude Code. The names alone are the caller's to give (third review of 0.65.24: a stand-in so named, started
// in another role's folder by a command that had detached itself, was that role):
//   - `exec -a claude sh`, or a shell script called claude, is a shell, and a shell is not a session;
//   - `exec -a claude node x.js` is node with another first argument: node counts only when the kernel's own name
//     for the process is claude (a node install sets its title, which sets that name; the first argument does
//     not), or when it runs the package's cli.js or a versioned file.
// The kernel's name is claude for a node process only through its title. The name of the file node was started
// through (a link named claude) is not it: a node that names its own main thread (24 does: MainThread) replaces
// the name the kernel took from that file, an older one keeps it, so nothing may rest on it. Measured on the real
// forms, on node 22.23 and 24.24 (lib/session-identity.test.js lists each as read): a native program is known by
// its file wherever it is kept (the install's versions folder, the npm package's bin/claude.exe, the VS Code
// extension's resources/native-binary/claude, the SDK's platform package); the JavaScript package (2.0.0) gives
// itself the title claude at its start, and from then on reads as comm claude with the one-word command line on
// both nodes. Until it has (its first moments, before it runs anything) it is `node <prefix>/bin/claude`, which
// is not taken for a session on either. node's own file may carry its version (node-22, node22: a distribution
// that installs several beside each other).
// Where the program file cannot be read the names decide, as before, so a real session is never taken for a plain
// shell. What this does not stop: a copy of any program saved under the name claude, a script saved as
// claude-code/cli.js, or node that sets its own title; see the header.
const NODE_LIKE = /^(?:node|nodejs|bun)(?:-?\d+(?:\.\d+)*)?(?:\.exe)?$/;
const CLI_ARG = (a) => /claude-code[\\/](?:.*[\\/])?cli\.(?:js|mjs|cjs)$/.test(a) || /[\\/]claude[\\/]versions[\\/][^\\/\s]+$/.test(a);
const argvOf = (p) => (Array.isArray(p.argv) ? p.argv.map(String) : []);
function looksLikeSession(p) {
  const exe = String(p.exe || '');
  const argv = argvOf(p);
  if (p.comm === 'claude' || /^claude(?:\.exe)?$/.test(base(exe))) return true;
  if (/[\\/]claude[\\/]versions[\\/][^\\/]+$/.test(exe)) return true;
  // a rewritten title is one string: "claude remote-control --name ..."
  const first = String(argv[0] || '').split(/\s+/)[0];
  if (/^claude(?:\.exe)?$/.test(base(first))) return true;
  return argv.slice(0, 3).some(CLI_ARG);
}
function isSession(p) {
  if (!p || !looksLikeSession(p)) return false;
  const exe = String(p.exe || '');
  if (!exe || /claude/i.test(base(exe)) || /[\\/]claude[\\/]versions[\\/][^\\/]+$/.test(exe)) return true;
  if (!NODE_LIKE.test(base(exe))) return false;
  return p.comm === 'claude' || argvOf(p).slice(0, 3).some(CLI_ARG);
}

// Claude Code's background service (`claude daemon run`) and the process it holds a hosted session's terminal in
// (`claude bg-pty-host`): they hold sessions and are none themselves. The service outlives the session that first
// started it, keeps that session's environment and cgroup, and hands both to every session it hosts afterwards,
// for whoever asks (measured on a host: the service ran inside the Chief of Staff's unit, with its variables, and
// hosted sessions working in unrelated folders). So what is under it is hosted: who started it is not known from
// its environment or its cgroup, only its own working directory says what it is.
function isService(p) {
  if (!isSession(p)) return false;
  const words = argvOf(p).join(' ').split(/\s+/).filter(Boolean);
  return words[1] === 'daemon' || words[1] === 'bg-pty-host' || words.includes('--bg-pty-host');
}

// ---- reading the processes ----
// Linux. Three things a command can arrange for itself without any right, through a user namespace (bubblewrap,
// unshare), and what is read so that none of them is believed:
//   - a directory of its own in place of /proc, or of one process's entry: every file read must be on the kernel's
//     own proc filesystem (statfs says so), else it is not read;
//   - a process namespace of its own, where the processes above cannot be seen and process 1 can be given any
//     name (a program called systemd): the tree is the machine's whole tree only when this process is in the
//     machine's first process namespace, which the kernel marks with a fixed number (PROC_PID_INIT_INO);
//   - its own number in that namespace: the process is found through /proc/self, not by the number it sees.
const PROC_FS = 0x9fa0;
const FIRST_PID_NS = 'pid:[4026531836]';
const FIRST_USER_NS = 'user:[4026531837]';
const WHOLE_UID_MAP = ['0', '0', '4294967295'];
// systemctl, from the places a system keeps it, never from the command's PATH (a command puts its own first)
const SYSTEMCTL_PLACES = ['/usr/bin/systemctl', '/bin/systemctl', '/usr/sbin/systemctl', '/sbin/systemctl', '/run/current-system/sw/bin/systemctl'];
const UNIT_NAME = /^[A-Za-z0-9@_.:\\-]{1,255}$/;
// The service manager's own word on a service: `systemctl [--user] show <unit>` -> text, or throws. Its environment
// is given here, not inherited: the user manager is reached through this account's runtime directory, which the
// command's XDG_RUNTIME_DIR could point elsewhere. Only on the real /proc (a test gives its own).
function systemctlShow(unit, { user, uid }) {
  const bin = SYSTEMCTL_PLACES.find((f) => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch (err) { return false; } });
  if (!bin) throw new Error('no systemctl');
  const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C', ...(user ? { XDG_RUNTIME_DIR: `/run/user/${uid}` } : {}) };
  return require('child_process').execFileSync(bin, [...(user ? ['--user'] : []), 'show', '-p', 'MainPID', '-p', 'ControlPID', '--', unit], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], env });
}
function linuxProcs({ pid = null, me = process.pid, root = '/proc', readFile = fs.readFileSync, readlink = fs.readlinkSync, readdir = fs.readdirSync, myUid = () => (typeof process.getuid === 'function' ? process.getuid() : null), statfs = root === '/proc' ? (p) => fs.statfsSync(p).type : () => PROC_FS, systemctl = root === '/proc' ? systemctlShow : null } = {}) {
  const asked = new Map();
  const real = (p) => { try { return Number(statfs(p)) === PROC_FS; } catch (err) { return false; } };
  const text = (f) => { if (!real(f)) return null; try { return readFile(f, 'utf8'); } catch (err) { return null; } };
  // a link is read from a process's own entry, which must be the kernel's (the link's target is elsewhere)
  const link = (dir, name) => { if (!real(dir)) return null; try { return String(readlink(`${dir}/${name}`)).replace(/ \(deleted\)$/, ''); } catch (err) { return null; } };
  // pid (comm) state ppid ...: comm may hold spaces and brackets, so it is cut at the last ")". The number the
  // file itself gives must be the entry's: another process's real entry laid over this one is not read.
  // After the parent come the process group, the session (the number of its leader) and the controlling terminal
  // (0: none); they are read where the line holds them.
  const stat = (p) => { const m = /^(\d+) \(([\s\S]*)\) \S (\d+) (?:-?\d+ (\d+) (-?\d+) )?/.exec(text(`${root}/${p}/stat`) || ''); return m && Number(m[1]) === Number(p) ? { comm: m[2], ppid: Number(m[3]), sid: m[4] === undefined ? null : Number(m[4]), tty: m[5] === undefined ? null : Number(m[5]) } : null; };
  // the account a process runs as (its real user id), from the kernel's own status file
  const owner = (p) => { const m = /^Uid:\s+(\d+)/m.exec(text(`${root}/${p}/status`) || ''); return m ? Number(m[1]) : null; };
  // this command's own entry is the one /proc/self gives, and the number in it must be this process's own
  const seen = pid ? null : Number((/^(\d+) /.exec(text(`${root}/self/stat`) || '') || [])[1]) || null;
  const own = pid || (seen === me ? seen : null);
  const why = typeof fs.statfsSync !== 'function' && root === '/proc' ? 'this node cannot check that /proc is the kernel\'s own (fs.statfsSync is missing)'
    : !pid && seen && seen !== me ? `${root} gives this command the number ${seen} and it runs as ${me}: it is in a process namespace of its own, or that /proc is not its own`
      : !own || !stat(own) ? `${root} cannot be read here, or is not the kernel's own` : null;
  return {
    platform: 'linux',
    self: own,
    ...(why ? { unsupported: why } : {}),
    read(p) {
      const m = stat(p);
      if (!m) return null;
      const cmd = text(`${root}/${p}/cmdline`);
      return { pid: p, ppid: m.ppid, comm: m.comm, exe: link(`${root}/${p}`, 'exe'), argv: cmd === null ? null : cmd.split('\0').filter(Boolean), cwd: link(`${root}/${p}`, 'cwd'), sid: m.sid, tty: m.tty, uid: owner(p) };
    },
    // this account, and every process on the machine (for a command left behind: whether a Claude Code session runs here)
    uid: () => myUid(),
    all: () => { if (!real(root)) return null; try { return readdir(root).filter((n) => /^\d+$/.test(n)).map(Number); } catch (err) { return null; } },
    // The main and control processes the service manager names for a service: { main, control } (0: none), or null
    // when it cannot be asked (no systemctl, no manager to reach, an answer that does not parse). user: the unit is
    // this account's own manager's. Asked once per unit.
    unitPids(unit, { user = false } = {}) {
      const key = `${user ? 'user' : 'system'}:${unit}`;
      if (asked.has(key)) return asked.get(key);
      let out = null;
      try {
        const uid = myUid();
        if (systemctl && UNIT_NAME.test(String(unit)) && (!user || Number.isInteger(uid))) {
          const text = String(systemctl(unit, { user, uid }));
          const num = (k) => { const m = new RegExp(`^${k}=(\\d+)$`, 'm').exec(text); return m ? Number(m[1]) : null; };
          const main = num('MainPID');
          const control = num('ControlPID');
          if (main !== null && control !== null) out = { main, control };
        }
      } catch (err) { out = null; }
      asked.set(key, out);
      return out;
    },
    environ(p) {
      const t = text(`${root}/${p}/environ`);
      if (t === null) return null;
      const out = {};
      for (const kv of t.split('\0')) { const i = kv.indexOf('='); if (i > 0) out[kv.slice(0, i)] = kv.slice(i + 1); }
      return out;
    },
    cgroup(p) {
      const t = text(`${root}/${p}/cgroup`);
      if (t === null) return null;
      // cgroup v2: "0::/user.slice/.../unit"; v1: the name=systemd line
      const line = t.split('\n').find((l) => /^0::/.test(l)) || t.split('\n').find((l) => /name=systemd/.test(l)) || '';
      return line.split(':').slice(2).join(':') || null;
    },
    // whether process 1 here is the machine's first process: this process is in the machine's first process namespace
    firstIsHost: () => Boolean(own) && link(`${root}/${own}/ns`, 'pid') === FIRST_PID_NS,
    // whether this process is in a user namespace of its own (one anyone can make): false only when both the
    // namespace is the machine's first and every id is mapped; null where neither can be read
    ownUserNs: () => {
      if (!own) return null;
      const t = text(`${root}/${own}/uid_map`);
      const ns = link(`${root}/${own}/ns`, 'user');
      if (t === null && ns === null) return null;
      return !(ns === FIRST_USER_NS && t !== null && t.trim().split(/\s+/).join(' ') === WHOLE_UID_MAP.join(' '));
    },
  };
}

// macOS has no /proc: the process table from ps, a process's working directory from lsof. The environment a
// process was started with is not read there (environ -> null), so nothing is cross-checked against it and the
// job's variables come from the role folder's settings (trustedEnv). Built to the documented output of
// `ps -A -o pid=,ppid=,comm=`, `ps -o args= -p` and `lsof -a -d cwd -p <pid> -Fn`; any read that fails or does not
// parse leaves the fact unread, and an unread fact refuses, it never grants.
function darwinProcs({ pid = process.pid, exec } = {}) {
  const run = exec || ((cmd, args) => require('child_process').execFileSync(cmd, args, { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] }));
  let table = null;
  let why = null;
  try {
    table = new Map();
    for (const line of String(run('ps', ['-A', '-o', 'pid=,ppid=,comm='])).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*\S)\s*$/.exec(line);
      if (m) table.set(Number(m[1]), { ppid: Number(m[2]), path: m[3] });
    }
    if (!table.has(pid)) { why = 'ps does not list this process'; table = null; }
  } catch (err) { table = null; why = `ps could not be run (${String((err && err.message) || err).split('\n')[0].slice(0, 100)})`; }
  return {
    platform: 'darwin',
    self: pid,
    ...(table ? {} : { unsupported: why }),
    read(p) {
      const row = table && table.get(p);
      if (!row) return null;
      let argv = null;
      try { argv = String(run('ps', ['-o', 'args=', '-p', String(p)])).trim().split(/\s+/).filter(Boolean); } catch (err) { argv = null; }
      let cwd = null;
      try {
        const lines = String(run('lsof', ['-a', '-d', 'cwd', '-p', String(p), '-Fn'])).split('\n');
        const at = lines.indexOf('fcwd');
        const n = at >= 0 ? lines.slice(at + 1).find((l) => /^[nfp]/.test(l)) : null;
        cwd = n && n[0] === 'n' && path.isAbsolute(n.slice(1)) ? n.slice(1) : null;
      } catch (err) { cwd = null; }
      return { pid: p, ppid: row.ppid, comm: base(row.path), exe: row.path, argv, cwd };
    },
    environ() { return null; },
    cgroup() { return null; },
  };
}

function realProcs({ platform = process.platform } = {}) {
  if (platform === 'linux') return linuxProcs();
  if (platform === 'darwin') return darwinProcs();
  return { platform, self: process.pid, unsupported: `the processes above a command are not read on ${platform}`, read: () => null, environ: () => null, cgroup: () => null };
}

// A test file's process reads no process of the machine it runs on: its first statement (testing/role-env.js
// clearRoleEnv) sets what its calls see when they inject nothing. Honoured only while the program node runs IS a
// test file, so a command cannot turn it on: loading a test file into another script (NODE_OPTIONS --require)
// leaves that script reading the real processes.
let forTests = null;
let cached = null;
const mainIsTest = () => Boolean(require.main && /\.test\.[cm]?js$/.test(String(require.main.filename || '')));
function useProcsForTests(procs) { forTests = procs; }
function defaultProcs() {
  if (forTests && mainIsTest()) return forTests;
  if (!cached) cached = realProcs();
  return cached;
}

// ---- the marker ----
// The role marker in or above dir: { marker, file } | { unreadable: file } | null
function markerAt(dir) {
  for (let d = path.resolve(dir); ;) {
    const f = path.join(d, MARKER);
    if (fs.existsSync(f)) {
      try { const m = JSON.parse(fs.readFileSync(f, 'utf8')); return m && typeof m === 'object' && !Array.isArray(m) ? { marker: m, file: f } : { unreadable: f }; } catch (err) { return { unreadable: f }; }
    }
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

// ---- the committed manifest ----
// git, from the places a system keeps it and then the directories of the session process's own PATH (which no
// command of the session can change), never from the command's PATH: a `git` put first there answered for the
// committed manifest. -> its path | null
const GIT_PLACES = ['/usr/bin/git', '/bin/git', '/usr/local/bin/git', '/opt/homebrew/bin/git', '/opt/local/bin/git', '/usr/local/git/bin/git', '/run/current-system/sw/bin/git', '/nix/var/nix/profiles/default/bin/git'];
function trustedGit(sessionPath, { places = GIT_PLACES } = {}) { return trustedGits(sessionPath, { places })[0] || null; }
// every git there, in that order, each program once (a place that is a link to another counts as that other)
function trustedGits(sessionPath, { places = GIT_PLACES } = {}) {
  const dirs = String(sessionPath || '').split(path.delimiter).filter((d) => d && path.isAbsolute(d));
  const found = [];
  const seen = new Set();
  for (const f of [...places, ...dirs.map((d) => path.join(d, 'git'))]) {
    try {
      fs.accessSync(f, fs.constants.X_OK);
      if (!fs.statSync(f).isFile()) continue;
      const real = fs.realpathSync(f);
      if (seen.has(real)) continue;
      seen.add(real);
      found.push(f);
    } catch (err) { /* next */ }
  }
  return found;
}
// Whether a program is one only the machine's administrator can change: the file and every directory above it
// belong to root and nobody else can write them. A git that fails this is not asked for a second answer (below):
// a session's own account could have put it there, in a directory of its PATH that it can write.
function administratorsOwn(file, { stat = fs.statSync } = {}) {
  let p;
  try { p = fs.realpathSync(file); } catch (err) { return false; }
  for (;;) {
    let st;
    try { st = stat(p); } catch (err) { return false; }
    if (st.uid !== 0 || (st.mode & 0o002) || ((st.mode & 0o020) && st.gid !== 0)) return false;
    const up = path.dirname(p);
    if (up === p) return true;
    p = up;
  }
}
// Runs that git in the project root with an environment given here: none of the command's GIT_ variables (they
// point git at another repository), its HOME or its PATH, and with replace refs off (`git replace <committed blob>
// <edited blob>` made HEAD show the edited file with no commit). -> (root, args) => { status, stdout, stderr }
function gitRunner(bin, { home = () => os.userInfo().homedir, timeout = 10000 } = {}) {
  let h = null;
  try { h = home(); } catch (err) { h = null; }
  const env = { PATH: `${path.dirname(bin)}${path.delimiter}/usr/bin${path.delimiter}/bin`, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', ...(h ? { HOME: h } : {}) };
  return (root, args) => {
    const r = require('child_process').spawnSync(bin, args, { cwd: root, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'], env });
    return { status: r.error ? null : r.status, stdout: String(r.stdout || ''), stderr: r.error ? String(r.error.message) : String(r.stderr || '') };
  };
}
// whether a directory, or one above it, holds a git repository (.git: a directory, or a worktree's file)
function inRepository(dir) {
  for (let d = path.resolve(dir); ;) {
    if (fs.existsSync(path.join(d, '.git'))) return true;
    const up = path.dirname(d);
    if (up === d) return false;
    d = up;
  }
}
const TEAM_FILE = '.delivery/team/team.json';
// The role the project's committed team.json (git HEAD) gives an instance:
//   { roleId }       it is committed with that role
//   { absent: true } a manifest is committed and does not name it
//   null             there is nothing committed to compare with: no git repository, a repository with no commit
//                    and no ref at all, a team.json nobody committed or one that does not parse (a first setup,
//                    which is not refused for it), a repository this account's git will not read (owned by another
//                    account), or no git in any place this check takes it from
//   { problem }      the repository is there and git could not read it (a broken repository or configuration, a
//                    timeout), or HEAD names no commit while the repository has refs (`git checkout --orphan`
//                    made a committed project read as "no commit yet"): the role is then not taken, because
//                    breaking the read is as cheap as an edit
// A project kept in a subdirectory of its repository is read from its own root.
// The first git of those places is asked. When it cannot read the repository (an older git and a repository in a
// newer format refused every role session of the project), the next ones are asked before a problem is concluded,
// and only those that are the administrator's own: the answer of a git the session's account could have written is
// not taken over a failed read, or breaking the read and putting a `git` in a directory of the session's PATH
// would pass for a commit. The problem reported is the first git's.
// git (tests): (root, args) -> { status, stdout, stderr }; sessionPath: the session process's own PATH; places,
// own (tests): the fixed places and what counts as the administrator's own.
function committedRole(projectRoot, instance, { git, sessionPath, places, own = administratorsOwn } = {}) {
  if (git) return committedWith(git, projectRoot, instance);
  if (!inRepository(projectRoot)) return null;
  let first = null;
  for (const bin of trustedGits(sessionPath, { places })) {
    if (first && !own(bin)) continue;
    const r = committedWith(gitRunner(bin), projectRoot, instance);
    if (!r || !r.problem) return r;
    first = first || r;
  }
  return first;
}
function committedWith(run, projectRoot, instance) {
  const M = require('./manifest.js');
  const line = (r) => String(r.stderr || '').trim().split('\n')[0].slice(0, 160) || (r.status === null ? 'git did not run' : `git ended with status ${r.status}`);
  // git's own refusal of a repository another account owns, which is the first thing it says. Only that line: the
  // words anywhere in what git printed were also a broken include whose path holds them (or holds a line break and
  // then them), which a session can write.
  const notOurs = (r) => /^fatal: detected dubious ownership in repository at /.test(String(r.stderr || '').split('\n')[0]);
  const unread = (r) => (notOurs(r) ? null : { problem: `the team.json ${projectRoot} committed cannot be read (${line(r)})` });
  const head = run(projectRoot, ['rev-parse', '-q', '--verify', 'HEAD^{commit}']);
  if (head.status === 1) {
    // HEAD names no commit. With no ref at all this is a repository nobody committed to yet; with any, the project
    // has history and HEAD was pointed away from it
    const refs = run(projectRoot, ['for-each-ref', '--count=1', '--format=%(refname)']);
    if (refs.status !== 0) return unread(refs);
    const ref = refs.stdout.trim().split('\n')[0].slice(0, 100);
    return ref ? { problem: `the team.json ${projectRoot} committed cannot be read (HEAD names no commit, and the repository has refs such as ${ref}: check out the branch the team is committed on)` } : null;
  }
  if (head.status !== 0) return unread(head);
  const listed = run(projectRoot, ['ls-tree', '-z', '--name-only', 'HEAD', '--', TEAM_FILE]);
  if (listed.status !== 0) return unread(listed);
  if (!listed.stdout.replace(/\0/g, '').trim()) return null;
  const shown = run(projectRoot, ['show', `HEAD:./${TEAM_FILE}`]);
  if (shown.status !== 0) return unread(shown);
  let entry;
  try {
    const team = JSON.parse(shown.stdout);
    if (!team || typeof team !== 'object' || Array.isArray(team)) return null;
    entry = M.expandInstances(team).find((i) => i.instance === instance);
  } catch (err) { return null; }
  return entry ? { roleId: M.canonicalRoleId(entry.role.id) } : { absent: true };
}

// Whether a marker is its folder's own. -> { team, roleId } | { problem }
// The role is the one the working team.json gives the instance, and the committed team.json (git HEAD) must give
// it the same: a role session can write the working file with its own shell (its permission rules cover Edit and
// Write, not Bash), and with it and its own marker took any role of the team (third review of 0.65.24). An
// instance the committed manifest does not name is refused too: every writer of team.json commits it before a
// session of the new instance runs a command (team-role.js with each change, start.js before it prepares a
// folder, and it says so when the commit fails). A commit is not out of a session's reach either; it is a record
// in the project's history, which an edit is not.
function placed(marker, roleDir, { git, sessionPath } = {}) {
  const M = require('./manifest.js');
  if (typeof marker.instance !== 'string' || !marker.instance) return { problem: 'it names no instance' };
  if (typeof marker.project_root !== 'string' || !path.isAbsolute(marker.project_root)) return { problem: 'it names no absolute project_root' };
  let team;
  try { team = M.loadManifest(marker.project_root).team; } catch (err) { return { problem: `the team.json of ${marker.project_root} cannot be read (${String(err.message).split('\n')[0].slice(0, 100)})` }; }
  const entry = M.expandInstances(team).find((i) => i.instance === marker.instance);
  if (!entry) return { problem: `${marker.instance} is not an instance in the team.json of ${marker.project_root}` };
  if (entry.role.retired) return { problem: `${marker.instance} is retired in the team.json of ${marker.project_root}` };
  const roleId = M.canonicalRoleId(entry.role.id);
  if (marker.role !== undefined && M.canonicalRoleId(marker.role) !== roleId) return { problem: `it says role ${marker.role}, and team.json says ${marker.instance} is ${roleId}` };
  const committed = committedRole(marker.project_root, marker.instance, { git, sessionPath });
  if (committed && committed.problem) return { problem: `${committed.problem}, so that ${marker.instance} is ${roleId} there is not established` };
  if (committed && committed.absent) return { problem: `the team.json of ${marker.project_root} names ${marker.instance}, and the one it committed (git HEAD) does not: a role nobody committed is not taken. Commit the manifest (team-role.js and start.js do) and run this again` };
  if (committed && committed.roleId !== roleId) return { problem: `the team.json of ${marker.project_root} says ${marker.instance} is ${roleId}, and the one it committed (git HEAD) says ${committed.roleId}: a change of role nobody committed is not taken` };
  if (path.basename(roleDir) !== marker.instance) return { problem: `the folder is not named for ${marker.instance}` };
  const expected = [];
  if (PLAIN_NAME.test(String(team.project || ''))) expected.push(path.join(path.dirname(marker.project_root), `${team.project}-team`, marker.instance));
  // a folder outside the default place: the one prepare-role.js recorded when it made it (--team-dir), or the one the
  // session registered from (an older team)
  try {
    const R = require('./roster.js');
    const prepared = R.preparedDir(marker.project_root, marker.instance);
    if (prepared) expected.push(prepared);
    const e = (R.readRoster(marker.project_root).instances || {})[marker.instance];
    if (e && typeof e.role_dir === 'string' && path.isAbsolute(e.role_dir)) expected.push(e.role_dir);
  } catch (err) { /* no roster */ }
  if (!expected.some((d) => real(d) === real(roleDir))) return { problem: `${marker.project_root} keeps ${marker.instance} in ${expected[0] || 'no folder that can be read'}, not here` };
  return { team, roleId };
}

// ---- a command left behind by what started it ----
// Whether this command was detached from a Claude Code session that still runs: text, or null. Claude Code starts
// each command as the leader of a shell session of its own, and a command that leaves its shell behind keeps that
// session. A leader that still runs, is not above this command and has a Claude Code process above itself: the
// command was started by that session and is no longer under it. (Once the leader has gone there is nothing to
// read here; origin below is what reads a command with nothing above it.)
function cutFromSession(procs, self, chain) {
  if (!Number.isInteger(self.sid) || !(self.sid > 0) || self.sid === self.pid || chain.some((p) => p.pid === self.sid)) return null;
  for (let pid = self.sid, n = 0; pid > 0 && n < MAX_DEPTH; n++) {
    const p = procs.read(pid);
    if (!p) return null;
    if (isSession(p)) return `it was started in the shell session of process ${self.sid}, a command of the Claude Code process ${p.pid}, and that process is not above it: it was detached from its session (a background subshell, nohup, disown)`;
    if (pid === 1) return null;
    pid = p.ppid;
  }
  return null;
}

// Where a command with no Claude Code process above it came from, by the topmost process above it (the one the
// service manager holds): { how, top, holder, unit? }.
//   untold    nothing to tell by: the first process is not systemd, or the reader gives no terminal or account
//             (macOS). Nothing is concluded.
//   terminal  the command has a controlling terminal
//   account   the topmost process runs as another account
//   unit      the service manager started the topmost process itself, for the service its cgroup names: it names
//             that process as the service's main or control process (asked: true). Where it cannot be asked
//             (asked: false), the mark systemd leaves on what it starts is taken instead: its own number in
//             SYSTEMD_EXEC_PID (248 and later), or before that its unit's INVOCATION_ID on the leader of a session
//             of its own. A command can give itself that mark, which is why the answer comes first.
//   left      none of these: this account's own process, held by the service manager because its starter has gone
const USER_MANAGER = /\/user@\d+\.service\/init\.scope$/;
// The topmost process that is not a service manager (the child of process 1, or of this account's own manager) and
// the manager that holds it: { top, holder }, or null where process 1 is not systemd.
function topOf(procs, self, chain) {
  const first = chain[chain.length - 1];
  if (!first || first.pid !== 1 || first.comm !== 'systemd') return null;
  let i = chain.length - 2;
  if (i >= 0 && chain[i].comm === 'systemd' && USER_MANAGER.test(String(procs.cgroup(chain[i].pid) || ''))) i -= 1;
  return { top: i >= 0 ? chain[i] : self, holder: chain[i + 1] || first };
}
// The mark systemd leaves on what it starts: its own number in SYSTEMD_EXEC_PID (248 and later), or before that its
// unit's INVOCATION_ID on the leader of a session of its own. A command can give itself that mark.
function marked(procs, top) {
  const env = procs.environ(top.pid);
  return Boolean(env) && (env.SYSTEMD_EXEC_PID !== undefined ? String(env.SYSTEMD_EXEC_PID) === String(top.pid) : Boolean(env.INVOCATION_ID) && top.sid === top.pid);
}
// Whether a command with no session above it, inside a role session's unit, is that unit's own start: the process
// the service manager started for the unit, or one under it (the project's launcher starts the script as its
// child). pids: the command, then each process above it (identify gives them with noSessionInUnit).
//   - The service manager names the unit's main process: the answer is whether that process is the command or
//     above it. A command some session started detached inside the unit has left it, and is refused.
//   - The manager cannot be asked (no systemctl, no answer in time, an answer that does not parse), or names no
//     main process yet: the topmost process must be held by the service manager, be in this unit, and carry the
//     mark systemd leaves on what it starts, which is what origin() takes where it cannot ask. Before this, one
//     systemctl call that failed, was slow, or answered 0 refused the unit's own start, and the unit restarted
//     without end (second review of 0.65.24; the same path as the 0.65.22 outage). A detached command can give
//     itself that mark, so where the manager cannot be asked it passes too: for run-session it gains nothing by
//     it, since the unit is its own role's, and a role session may start its own instance in any case.
function unitStarted(procs, pids, unit) {
  if (!procs || !Array.isArray(pids) || !pids.length || !unit) return false;
  const ps = pids.map((p) => procs.read(p));
  if (ps.some((p) => !p)) return false;
  const t = topOf(procs, ps[0], ps.slice(1));
  if (!t) return false;
  const cg = String(procs.cgroup(t.top.pid) || '');
  if (base(cg) !== unit) return false;
  const named = typeof procs.unitPids === 'function' ? procs.unitPids(unit, { user: /\/user@\d+\.service\//.test(cg) }) : null;
  if (named && Number.isInteger(named.main) && named.main > 0) return pids.includes(named.main);
  return marked(procs, t.top);
}
function origin(procs, self, chain) {
  const t = topOf(procs, self, chain);
  if (!t) return { how: 'untold' };
  const { top, holder } = t;
  if (Number.isInteger(self.tty) && self.tty !== 0) return { how: 'terminal', top, holder };
  if (self.tty === undefined || self.tty === null || typeof procs.uid !== 'function') return { how: 'untold' };
  const mine = procs.uid();
  if (mine === null || mine === undefined || top.uid === null || top.uid === undefined) return { how: 'untold' };
  if (top.uid !== mine) return { how: 'account', top, holder };
  const cg = String(procs.cgroup(top.pid) || '');
  const unit = base(cg);
  if (/\.service$/.test(unit)) {
    const named = typeof procs.unitPids === 'function' ? procs.unitPids(unit, { user: /\/user@\d+\.service\//.test(cg) }) : null;
    if (named) {
      if (named.main === top.pid || named.control === top.pid) return { how: 'unit', unit, asked: true, top, holder };
    } else {
      if (marked(procs, top)) return { how: 'unit', unit, asked: false, top, holder };
    }
  }
  return { how: 'left', top, holder };
}

// ---- who runs this command ----
function identify({ procs = defaultProcs(), git } = {}) {
  // selfMade: the processes cannot be read from inside a user namespace, which any session can make around a
  // command (or whether this is one cannot be read): a session may have made it to hide itself. A container
  // the machine's administrator runs, and a platform with no reader, are not that.
  const unknown = (why) => ({ kind: 'unknown', why, ...(procs && typeof procs.ownUserNs === 'function' && procs.ownUserNs() !== false ? { selfMade: true } : {}) });
  if (!procs || procs.unsupported) return unknown((procs && procs.unsupported) || 'the processes above this command cannot be read');
  const self = procs.read(procs.self);
  if (!self) return unknown('this command\'s own process cannot be read');
  // This command's own unit, read before the processes above, so that a tree that cannot be read to its end inside
  // a role session's unit is never a run from outside.
  const cg = procs.cgroup(procs.self);
  const unit = cg ? base(cg) : null;
  const inSessionUnit = Boolean(unit && SESSION_UNIT.test(unit));
  const unseen = (why) => (inSessionUnit ? { kind: 'unclear', unit, why: `this command runs in ${unit}, the unit of a role session, and ${why}` } : unknown(why));
  const chain = [];
  let complete = false;
  let boundary = null;
  for (let pid = self.ppid, n = 0; ; n++) {
    if (!(pid > 0)) { boundary = `the process tree ends at ${chain.length ? `process ${chain[chain.length - 1].pid} (${chain[chain.length - 1].comm})` : 'this command'}, which is not this machine's first process`; break; }
    // A command can put any number of processes above itself (a shell that starts a shell), so a tree too deep to
    // read is not "no session above": it is refused (second finding of the review of 0.65.24: it read as a run from
    // outside, and watchdog.js install --apply went on).
    if (n >= MAX_DEPTH) return { kind: 'unclear', why: `more than ${MAX_DEPTH} processes are above this command, so whether a role session is among them was not read` };
    const p = procs.read(pid);
    if (!p) return unseen(`process ${pid} above this command cannot be read`);
    chain.push(p);
    if (pid === 1) {
      // Linux says it by the process namespace (a name can be given to any program); elsewhere, by the name
      if (typeof procs.firstIsHost === 'function' ? procs.firstIsHost() === true : HOST_INITS.has(p.comm)) complete = true;
      else boundary = `process 1 here is ${p.comm || 'not named'}, not this machine's first process: this command runs in a sandbox or a container`;
      break;
    }
    pid = p.ppid;
  }
  // detached from a session that still runs: refused whatever is above it now
  const cut = cutFromSession(procs, self, chain);
  if (cut) return { kind: 'unclear', detached: true, why: cut };

  // The Claude Code processes above, nearest first. The background service and its terminal holder are none
  // (isService); what is under one of them is hosted.
  const above = chain.map((p, i) => ({ p, i })).filter(({ p }) => isSession(p));
  const serviceAt = chain.findIndex((p) => isService(p));
  const hostedAt = (i) => serviceAt > i;
  const sessions = above.filter(({ i }) => !isService(chain[i]));
  // The role folder each session above says it is for: the one it runs in (a session is a process started in its
  // role folder), and nothing else. Every one that says a folder must say the same one, so a session a role
  // session starts itself, in another role's folder, grants nothing.
  const claims = [];
  let startedAs = null;
  for (const { p: s, i } of sessions) {
    const what = `the Claude Code process ${s.pid} above this command`;
    if (!s.cwd) return { kind: 'unclear', why: `the working directory of ${what} cannot be read, so whether it is a role session is not known` };
    const env = procs.environ(s.pid);
    const here = markerAt(s.cwd);
    if (here && here.unreadable) return { kind: 'unclear', why: `the role marker ${here.unreadable} cannot be read` };
    const hosted = hostedAt(i);
    if (here) {
      // Inside a unit the plugin wrote for a role session, DELIVERY_ROLE in the process's own environment is what
      // that unit, scope or wake set, so it must be the marker's instance. A hosted session's environment and
      // cgroup are the background service's (measured on a host: a session in one project carried another
      // project's role variables), so there neither is compared.
      const u = base(procs.cgroup(s.pid) || '');
      if (!hosted && SESSION_UNIT.test(u) && env && env.DELIVERY_ROLE && env.DELIVERY_ROLE !== here.marker.instance) return { kind: 'unclear', why: `${what} runs in ${u}, which started it as ${env.DELIVERY_ROLE}, and the role marker ${here.file} names ${here.marker.instance}` };
      claims.push({ ...here, roleDir: path.dirname(here.file), pid: s.pid, env, hosted, via: 'its working directory' });
      continue;
    }
    // In no role folder: it is no role session, whatever role variables it was started with. Remembered, for a
    // session nothing hosts: those variables are what a role session's commands carry, and what a unit, a wake and
    // a start set (DELIVERY_ROLE), so it was started by one of them.
    if (!hosted && !startedAs && env && (env.DELIVERY_ROLE || env.DELIVERY_ROLE_ID || env.DELIVERY_ROLE_DIR)) startedAs = { s, env };
  }
  const dirs = [...new Set(claims.map((c) => real(c.roleDir)))];
  if (dirs.length > 1) return { kind: 'unclear', why: `the Claude Code processes above this command are for more than one role folder (${claims.map((c) => `${c.roleDir}, process ${c.pid}, by ${c.via}`).join('; ')}): one session inside another, so the role is not clear. A session that was only just started can stand under the one that started it for a minute: run the same command again then, and tell the Chief of Staff if it is still refused` };
  if (dirs.length === 1) {
    // the nearest one that says it: the session this command belongs to
    const c = claims[0];
    const p = placed(c.marker, c.roleDir, { git, sessionPath: c.env && c.env.PATH });
    // misplaced, marker: a role session whose folder no longer matches its project (a team.json that does not load or
    // no longer lists it), for a caller that says what to restore (operator.js)
    if (p.problem) return { kind: 'unclear', why: `the role marker ${c.file} is not that folder's own: ${p.problem}`, misplaced: true, marker: c.marker };
    // this command's own unit, when it is a role session's, is that instance's (host-manager.js roleUnitName,
    // lib/team-revive.js scopedCommand): a session started detached inside another role's unit stays in that unit.
    // Not for a hosted session: its unit is the one the background service happened to be started in.
    if (inSessionUnit && !c.hosted && !unitIsFor(unit, c.marker.instance, p.roleId)) return { kind: 'unclear', why: `this command runs in ${unit}, the unit of another role session, and the Claude Code process ${c.pid} above it is for ${c.marker.instance}` };
    return { kind: 'role', instance: c.marker.instance, roleId: p.roleId, roleDir: c.roleDir, projectRoot: c.marker.project_root, team: p.team, marker: c.marker, file: c.file, pid: c.pid, via: c.via, env: c.env || null, ...(c.hosted ? { hosted: true } : {}), ...(unit ? { unit } : {}) };
  }
  // No session in a role folder is above this command.
  const nearest = sessions.length ? sessions[0] : null;
  // run under the background service: by a session it hosts, or by the service itself
  const hosted = nearest ? hostedAt(nearest.i) : serviceAt >= 0;
  // unit and pids let the unit's own start command be told from a detached one (host-manager.js run-session):
  // the start command is the unit's main process or under it, a detached command is not
  if (inSessionUnit && !hosted) return { kind: 'unclear', unit, noSessionInUnit: true, pids: [procs.self, ...chain.map((p) => p.pid)], why: `this command runs in ${unit}, the unit of a role session, and ${nearest ? `the Claude Code process ${nearest.p.pid} above it runs in no role folder` : 'no role session is above it: it was started detached from its session'}` };
  if (startedAs) {
    const { s, env } = startedAs;
    const named = ['DELIVERY_ROLE', 'DELIVERY_ROLE_ID', 'DELIVERY_ROLE_DIR'].filter((k) => env[k]).map((k) => (k === 'DELIVERY_ROLE' ? `${k}=${env[k]}` : k)).join(', ');
    return { kind: 'unclear', why: `the Claude Code process ${s.pid} above this command was started with a role's variables (${named} in its own environment), its working directory ${s.cwd} holds no role marker, and no session in a role folder is above it: it was started by a role session's command, or as a role, and is not in that role's folder, so which role it acts for is not established. The variables never give a role` };
  }
  if (!complete) return unknown(`${boundary}, so a session above it cannot be seen`);
  // That no role session is above is what a session hiding itself would show. Inside a user namespace a command
  // can lay other processes' entries over those above it and over its own unit (a mount namespace needs no right
  // there), so there it is not concluded.
  if (typeof procs.ownUserNs === 'function' && procs.ownUserNs() !== false) return unknown('this command runs in a user namespace of its own, where what /proc shows above it can be put there by the command, so that no role session is above it is not taken from it');
  // A plain session. Hosted, and the background service runs inside a role session's unit: the service was started
  // from that role session, and who asked it for this one cannot be read (hidden below). The unit is read from the
  // service's own processes, which a command it hosts does not move, and from the command's own (a command can put
  // itself in a scope of its own: systemd-run --scope).
  if (nearest || hosted) {
    const serviceUnit = hosted ? chain.filter((p) => isService(p)).map((p) => base(procs.cgroup(p.pid) || '')).find((u) => SESSION_UNIT.test(u)) || (inSessionUnit ? unit : null) : null;
    return { kind: 'plain', pid: nearest ? nearest.p.pid : chain[serviceAt].pid, ...(hosted ? { hosted: true } : {}), ...(serviceUnit ? { unit: serviceUnit } : {}) };
  }
  // Nothing above is Claude Code: a run from outside any session, when the topmost process says where it came from
  const from = origin(procs, self, chain);
  if (from.how === 'left') {
    // no Claude Code process on this machine: there is none it could have left (a CI machine, a plain server)
    const pids = typeof procs.all === 'function' ? procs.all() : null;
    const sessionRuns = Array.isArray(pids) && pids.some((pid) => { try { return isSession(procs.read(pid)); } catch (err) { return false; } });
    if (sessionRuns) return { kind: 'unclear', detached: true, why: `no Claude Code process is above it, and it was not started from a terminal, by another account or by the service manager for a unit: ${from.top.pid === self.pid ? 'it' : `process ${from.top.pid} (${from.top.comm}) above it`} is held by ${from.holder.pid === 1 ? 'this machine\'s first process' : `the service manager (process ${from.holder.pid})`} because what started it has gone (a background subshell, nohup, disown, setsid), while Claude Code sessions run on this machine. A command left behind by a session is not a run from outside one` };
  }
  return { kind: 'none' };
}

// { root, team, roleId, instance, actor, roleDir } as lib/gate-context.js whoAmI gives it, from a role identity
const whoOf = (id) => ({ root: id.projectRoot, team: id.team, roleId: id.roleId, instance: id.instance, actor: sessionActor(id), roleDir: id.roleDir });

// The role variables as the session has them, rebuilt from the identity: code further down that still reads them
// (prepare-role's caller check, plugin-local's folder check) then judges the session that really runs.
const roleEnv = (env, id) => ({ ...env, DELIVERY_ROLE: id.instance, DELIVERY_ROLE_ID: id.roleId, DELIVERY_ROLE_DIR: id.roleDir, DELIVERY_PROJECT_ROOT: id.projectRoot });

// The actor a role session's records are written under: its role marker's (prepare-role writes it there, for that
// folder). Only a marker that names none falls back to the BEADS_ACTOR the session process was started with, and
// never for a hosted session: that variable is whatever started the process had, and a session hosted by Claude
// Code's background service was started with another role's (a builder's records were written under the Chief of
// Staff's actor). Never the command's own variable.
const sessionActor = (id) => (id.marker && typeof id.marker.actor === 'string' && id.marker.actor ? id.marker.actor : !id.hosted && id.env && typeof id.env.BEADS_ACTOR === 'string' && id.env.BEADS_ACTOR ? id.env.BEADS_ACTOR : null);

// How a decision that needs the caller's role takes it, from an identity: { role: id } (a role session runs the
// command: its role, whatever the command says), { refused: why } (a session is above and its role cannot be
// established, the command was left behind by what started it, or the processes cannot be read while the command
// names a role), or { outside: true, said, hidden? } (no role session runs it: the command's own environment and
// directory are never a role; said is what they claim, if anything, for a caller that refuses on it; hidden: why
// "outside" is not established, below).
// DELIVERY_ROLE_DROPPED=1 on the command takes the role away (it can only refuse): verify-run.js runs a check step that
// is not marked --as-role with it, so the step, a descendant of the Reality Checker's session, writes nothing in its
// name. It is a convenience for a caller that means to drop its role, not a protection: the step can unset it.
// writes: the caller is about to change something a run from outside any session may change and a role session
// may not (units, role folders, installs, sessions). Then an identity whose "outside" is not established (hidden)
// is refused. Reads, dry runs and what needs a role anyway take the answer without it.
const DROPPED = 'DELIVERY_ROLE_DROPPED';
// Why "no role session runs this" is not established for this identity: text | null.
//   - a user namespace (bubblewrap, unshare) is a sandbox any session can make around a command, and the processes
//     above cannot be read from inside it; its variables can be blanked on the same command line;
//   - a session hosted by Claude Code's background service, where that service runs inside a role session's unit:
//     the service was started from that role session and starts a session for whoever asks, the role session
//     included, so who asked for this one cannot be read.
// Known gap (second review of 0.65.24): a container that is itself a user namespace reads as such a sandbox, with
// no session anywhere, so what only a run from outside may write is refused there from a shell, a plain session
// and the host job alike. The reason says so, and what works there: the role session that may run the command.
const CONTAINER_GAP = 'a container that is itself a user namespace, such as rootless podman, Gitpod or unprivileged LXC, reads the same: a known gap, and there it runs from the Chief of Staff\'s own session';
function hidden(id) {
  if (id && id.kind === 'unknown' && id.selfMade) return `whether a role session runs this command cannot be read (${id.why}), and this sandbox is one any session can make around a command, so it is not taken as a run from outside any role session (${CONTAINER_GAP})`;
  if (id && id.kind === 'plain' && id.hosted && id.unit) return `the Claude Code session that runs this command is hosted by Claude Code's background service, which runs inside ${id.unit}, the unit of a role session: the service starts a session for whoever asks, that role session included, so it is not taken as a run from outside any role session`;
  return null;
}
// Whether "no role session runs this command" is established: no Claude Code process is above it and where it came
// from is known (none), or the one above it is a plain session that is not hidden. Only then is the role a caller
// check judges the one the command's own variables and directory name, which can only refuse: the same command
// with none of them is not judged at all. Everywhere else (a sandbox, a session hosted inside a role session's
// unit, processes that cannot be read) nothing the command says is read, since there a variable naming the host
// manager or the Chief of Staff would let through what is otherwise refused (second review of 0.65.24: every
// session the background service hosts carries the variables of the role session that first started the service).
function outside(id) {
  return Boolean(id) && (id.kind === 'none' || (id.kind === 'plain' && !hidden(id)));
}
function judge(id, cwd, env, { writes = false } = {}) {
  if (id.kind === 'role' && env[DROPPED] === '1') return { refused: `this command was started with its role dropped (${DROPPED}=1: a check step verify-run.js runs without --as-role), so it acts for no role`, dropped: true };
  if (id.kind === 'role') return { role: id };
  if (id.kind === 'unclear') return { refused: id.why };
  const said = signs(cwd, env);
  if (said && id.kind === 'unknown') return { refused: `${said}, and whether a role session runs this command cannot be read (${id.why}); a role is never taken from a command's environment or directory` };
  const h = hidden(id);
  if (h && writes) return { refused: `${h}. ${id.kind === 'unknown' ? 'Run it outside the sandbox' : 'Run it from a terminal, or from a session started outside that unit'}`, hidden: h };
  return { outside: true, said, ...(h ? { hidden: h } : {}) };
}

// What this command's own environment and directory say about a role, read only to refuse: text | null.
function signs(cwd, env) {
  for (const k of ['DELIVERY_ROLE', 'DELIVERY_ROLE_ID', 'DELIVERY_ROLE_DIR']) if (env[k]) return `${k} is set`;
  const m = markerAt(cwd);
  return m ? `${path.dirname(m.file || m.unreadable)} is a role directory` : null;
}

// ---- the variables a host job is written with ----
// In a role session they are the session's, never the command's: an environment prefix on the command would
// otherwise be baked into a persistent job (CLAUDE_CONFIG_DIR picks the plugin copy the job runs, PATH the
// programs, XDG_CONFIG_HOME the host's team list, HOME where units are written). Each is taken from the session
// process's own environment, else from the env block prepare-role wrote in the role folder's settings, else left
// unset (HOME: the account's own). PATH is the session's and the settings' entries together, in that order: the
// settings add what a service manager's bare PATH lacks (prepare-role.js rolePath).
// -> { env (the given one with these replaced), home, notes: [line] }
const JOB_KEYS = ['CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'HOME', 'DELIVERY_HOST'];
function trustedEnv(id, env, { accountHome = () => os.userInfo().homedir } = {}) {
  let settings = {};
  try { const s = JSON.parse(fs.readFileSync(path.join(id.roleDir, '.claude', 'settings.local.json'), 'utf8')); if (s && s.env && typeof s.env === 'object') settings = s.env; } catch (err) { settings = {}; }
  const own = id.env || {};
  const pick = (k) => (typeof own[k] === 'string' && own[k] ? own[k] : typeof settings[k] === 'string' && settings[k] ? settings[k] : undefined);
  const out = { ...env };
  const notes = [];
  // said with where the value used comes from
  const used = id.env ? 'the session\'s is used.' : 'the settings\' value is used, because the session\'s own environment cannot be read here.';
  const source = id.env ? 'the session\'s own' : 'what the role folder\'s settings give';
  for (const k of JOB_KEYS) {
    let v = pick(k);
    if (k === 'HOME' && !v) { try { v = accountHome(); } catch (err) { v = undefined; } }
    if ((env[k] || '') !== (v || '')) notes.push(`${k} in this command's environment (${env[k] ? env[k] : 'not set'}) is not ${source} (${v || 'not set'}); ${used}`);
    if (v === undefined) delete out[k]; else out[k] = v;
  }
  const parts = (s) => String(s || '').split(path.delimiter).filter(Boolean);
  const trusted = [...new Set([...parts(own.PATH), ...parts(settings.PATH)])];
  const dropped = [...new Set(parts(env.PATH))].filter((d) => !trusted.includes(d));
  if (dropped.length) notes.push(`PATH in this command's environment holds ${dropped.length === 1 ? 'an entry' : 'entries'} ${id.env ? 'the session\'s does' : 'the role folder\'s settings do'} not (${dropped.slice(0, 5).join(path.delimiter)}${dropped.length > 5 ? ', ...' : ''}); ${id.env ? 'the session\'s PATH is used.' : 'the settings\' PATH is used.'}`);
  if (trusted.length) out.PATH = trusted.join(path.delimiter); else delete out.PATH;
  return { env: out, home: out.HOME || null, notes };
}

module.exports = { identify, outside, unitStarted, isSession, looksLikeSession, isService, markerAt, placed, committedRole, trustedGit, trustedGits, administratorsOwn, gitRunner, GIT_PLACES, origin, cutFromSession, whoOf, roleEnv, signs, judge, hidden, DROPPED, sessionActor, unitIsFor, trustedEnv, linuxProcs, darwinProcs, realProcs, defaultProcs, useProcsForTests, SESSION_UNIT, HOST_INITS, PLAIN_NAME, JOB_KEYS };

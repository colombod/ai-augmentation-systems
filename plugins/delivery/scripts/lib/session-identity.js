// scripts/lib/session-identity.js — which role session runs this command, read from what a command line cannot
// change: the processes above it.
//
// Why: a command's environment and working directory are the caller's to set. `DELIVERY_ROLE_DIR= node
// watchdog.js install`, typed after `cd <another team's chief-of-staff folder>`, was that team's Chief of Staff to a
// check that read the role from them (third review of 0.65.22). A role session is a Claude Code process started in
// a role folder, and every command the session runs is a descendant of that process: a command can start
// descendants of itself, never put a process above itself. So the role is read from the Claude Code processes above
// this one:
//   - each process above this one is read (Linux: /proc/<pid>/stat, exe, cmdline, cwd, environ; macOS: ps and
//     lsof), up to process 1;
//   - one that is Claude Code (isSession below) says which role it is by the role marker in or above its own
//     working directory; the environment and directory of this command, and of the shells between, say nothing;
//   - every Claude Code process above this command that runs in a role folder must run in the same one. A stand-in
//     the caller starts in another role folder is below the caller's own session, so the two disagree and nothing
//     is granted;
//   - one that runs in no role folder and was started with the role variables in its own environment (a session
//     a role session started elsewhere inherits them, and no command it runs can change them) is for the role
//     folder that environment names, and must agree with the others in the same way;
//   - the marker must be that folder's own: its instance is in its project's team.json, the folder is named for it
//     and is where that project keeps it (<project>-team/<instance>, or the roster's role_dir), and inside a unit
//     the plugin wrote, the role the unit started the process as (DELIVERY_ROLE in the process's own environment,
//     and the instance in the unit's name) is the marker's instance. A marker a session rewrote in its own folder
//     fails one of these.
// identify() -> { kind, ... }:
//   role     a role session runs this command: { instance, roleId, roleDir, projectRoot, team, marker, pid, env }
//            (env: the session process's own environment, null where it cannot be read)
//   plain    a Claude Code session that is no role session runs it
//   none     no Claude Code process is above it, and the processes were read up to this machine's first process
//   unknown  whether a session is above cannot be read: { why, selfMade? } (no /proc, a platform with no reader, or
//            a sandbox or container whose first process is not the machine's: what is above it cannot be seen;
//            selfMade: the sandbox is a user namespace, which any session can make around a command)
//   unclear  a session is above, or this command runs in a role session's unit, and which role it is cannot be
//            established: { why }. Nothing that needs a role is granted.
// What this does not do: it is not a sandbox. A session that can run any command as the owner's user can write the
// same files itself, load code into node (NODE_OPTIONS), or start a process outside its own tree (systemd-run
// --user, cron, a new Claude session). Inside a role session's own unit a detached command is still caught by its
// cgroup (unclear); elsewhere those forms are for the session's permission rules to refuse, not for this check.
//
// procs (tests give a fake; scripts/testing/fake-procs.js): { platform, self, read(pid) -> { ppid, comm, exe,
// argv, cwd } | null, environ(pid) -> object | null, cgroup(pid) -> string | null, unsupported?: why,
// firstIsHost?() -> whether process 1 is the machine's first (left out: by its name), ownUserNs?() }.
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

// A Claude Code process, by any of the names it runs under: the `claude` program (a native install, a link, the
// VS Code extension's or the SDK's copy), a native install's versioned file (.../claude/versions/<version>, which
// is what the kernel shows once the session re-executes itself), the title `claude` a node install gives itself,
// or node running the package's cli.js. Broad on purpose: a process wrongly taken for one can only add a
// disagreement (a refusal), while a session not recognised would leave its commands looking like a plain shell's.
function isSession(p) {
  if (!p) return false;
  const exe = String(p.exe || '');
  const argv = Array.isArray(p.argv) ? p.argv.map(String) : [];
  if (p.comm === 'claude' || /^claude(?:\.exe)?$/.test(base(exe))) return true;
  if (/[\\/]claude[\\/]versions[\\/][^\\/]+$/.test(exe)) return true;
  // a rewritten title is one string: "claude remote-control --name ..."
  const first = String(argv[0] || '').split(/\s+/)[0];
  if (/^claude(?:\.exe)?$/.test(base(first))) return true;
  return argv.slice(0, 3).some((a) => /claude-code[\\/](?:.*[\\/])?cli\.(?:js|mjs|cjs)$/.test(a) || /[\\/]claude[\\/]versions[\\/][^\\/\s]+$/.test(a));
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
function linuxProcs({ pid = null, me = process.pid, root = '/proc', readFile = fs.readFileSync, readlink = fs.readlinkSync, statfs = root === '/proc' ? (p) => fs.statfsSync(p).type : () => PROC_FS } = {}) {
  const real = (p) => { try { return Number(statfs(p)) === PROC_FS; } catch (err) { return false; } };
  const text = (f) => { if (!real(f)) return null; try { return readFile(f, 'utf8'); } catch (err) { return null; } };
  // a link is read from a process's own entry, which must be the kernel's (the link's target is elsewhere)
  const link = (dir, name) => { if (!real(dir)) return null; try { return String(readlink(`${dir}/${name}`)).replace(/ \(deleted\)$/, ''); } catch (err) { return null; } };
  // pid (comm) state ppid ...: comm may hold spaces and brackets, so it is cut at the last ")". The number the
  // file itself gives must be the entry's: another process's real entry laid over this one is not read.
  const stat = (p) => { const m = /^(\d+) \(([\s\S]*)\) \S (\d+) /.exec(text(`${root}/${p}/stat`) || ''); return m && Number(m[1]) === Number(p) ? { comm: m[2], ppid: Number(m[3]) } : null; };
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
      return { pid: p, ppid: m.ppid, comm: m.comm, exe: link(`${root}/${p}`, 'exe'), argv: cmd === null ? null : cmd.split('\0').filter(Boolean), cwd: link(`${root}/${p}`, 'cwd') };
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

// Whether a marker is its folder's own. -> { team, roleId } | { problem }
function placed(marker, roleDir) {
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
  if (path.basename(roleDir) !== marker.instance) return { problem: `the folder is not named for ${marker.instance}` };
  const expected = [];
  if (PLAIN_NAME.test(String(team.project || ''))) expected.push(path.join(path.dirname(marker.project_root), `${team.project}-team`, marker.instance));
  try { const e = (require('./roster.js').readRoster(marker.project_root).instances || {})[marker.instance]; if (e && typeof e.role_dir === 'string' && path.isAbsolute(e.role_dir)) expected.push(e.role_dir); } catch (err) { /* no roster */ }
  if (!expected.some((d) => real(d) === real(roleDir))) return { problem: `${marker.project_root} keeps ${marker.instance} in ${expected[0] || 'no folder that can be read'}, not here` };
  return { team, roleId };
}

// ---- who runs this command ----
function identify({ procs = defaultProcs() } = {}) {
  // selfMade: the processes cannot be read from inside a user namespace, which any session can make around a
  // command (or whether this is one cannot be read): a session may have made it to hide itself. A container
  // the machine's administrator runs, and a platform with no reader, are not that.
  const unknown = (why) => ({ kind: 'unknown', why, ...(procs && typeof procs.ownUserNs === 'function' && procs.ownUserNs() !== false ? { selfMade: true } : {}) });
  if (!procs || procs.unsupported) return unknown((procs && procs.unsupported) || 'the processes above this command cannot be read');
  const self = procs.read(procs.self);
  if (!self) return unknown('this command\'s own process cannot be read');
  const chain = [];
  let complete = false;
  let boundary = null;
  for (let pid = self.ppid, n = 0; ; n++) {
    if (!(pid > 0)) { boundary = `the process tree ends at ${chain.length ? `process ${chain[chain.length - 1].pid} (${chain[chain.length - 1].comm})` : 'this command'}, which is not this machine's first process`; break; }
    if (n >= MAX_DEPTH) return unknown(`more than ${MAX_DEPTH} processes are above this command`);
    const p = procs.read(pid);
    if (!p) return unknown(`process ${pid} above this command cannot be read`);
    chain.push(p);
    if (pid === 1) {
      // Linux says it by the process namespace (a name can be given to any program); elsewhere, by the name
      if (typeof procs.firstIsHost === 'function' ? procs.firstIsHost() === true : HOST_INITS.has(p.comm)) complete = true;
      else boundary = `process 1 here is ${p.comm || 'not named'}, not this machine's first process: this command runs in a sandbox or a container`;
      break;
    }
    pid = p.ppid;
  }
  // this command's own unit: a role session's unit holds only that session and what it started
  const cg = procs.cgroup(procs.self);
  const unit = cg ? base(cg) : null;
  const inSessionUnit = Boolean(unit && SESSION_UNIT.test(unit));

  const sessions = chain.filter(isSession);
  // The role folder each Claude Code process above says it is for. One that runs in a role folder: that folder (a
  // session is a process started in its role folder). One that does not, and was started with the role variables
  // in its own environment (a session a role session started elsewhere inherits them; no command it runs can
  // change them): the folder that environment names. Every one that says a folder must say the same one, so a
  // session a role session starts itself, in another role's folder or with another role's variables, grants nothing.
  const claims = [];
  for (const s of sessions) {
    const what = `the Claude Code process ${s.pid} above this command`;
    if (!s.cwd) return { kind: 'unclear', why: `the working directory of ${what} cannot be read, so whether it is a role session is not known` };
    const env = procs.environ(s.pid);
    const here = markerAt(s.cwd);
    if (here && here.unreadable) return { kind: 'unclear', why: `the role marker ${here.unreadable} cannot be read` };
    if (here) {
      // Inside a unit the plugin wrote for a role session, DELIVERY_ROLE in the process's own environment is what
      // that unit, scope or wake set, so it must be the marker's instance. Elsewhere it is not compared: a session
      // hosted by Claude Code's background service carries the environment of whatever first started that service
      // (measured on a host: a session in one project carried another project's role variables).
      const u = base(procs.cgroup(s.pid) || '');
      if (SESSION_UNIT.test(u) && env && env.DELIVERY_ROLE && env.DELIVERY_ROLE !== here.marker.instance) return { kind: 'unclear', why: `${what} runs in ${u}, which started it as ${env.DELIVERY_ROLE}, and the role marker ${here.file} names ${here.marker.instance}` };
      claims.push({ ...here, roleDir: path.dirname(here.file), pid: s.pid, env, via: 'its working directory' });
    } else if (env && (env.DELIVERY_ROLE || env.DELIVERY_ROLE_ID || env.DELIVERY_ROLE_DIR)) {
      const dir = env.DELIVERY_ROLE_DIR && path.isAbsolute(env.DELIVERY_ROLE_DIR) ? env.DELIVERY_ROLE_DIR : null;
      const f = dir ? path.join(dir, MARKER) : null;
      let m = null;
      try { m = f ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; } catch (err) { m = null; }
      if (!m || typeof m !== 'object' || Array.isArray(m)) return { kind: 'unclear', why: `${what} was started from a role session (${env.DELIVERY_ROLE ? `DELIVERY_ROLE=${env.DELIVERY_ROLE}` : 'a DELIVERY_ROLE variable'} in its own environment), its working directory ${s.cwd} holds no role marker, and ${dir ? `the one in ${dir} cannot be read` : 'that environment names no role folder'}` };
      claims.push({ marker: m, file: f, roleDir: dir, pid: s.pid, env, via: 'the environment it was started with' });
    }
  }
  const dirs = [...new Set(claims.map((c) => real(c.roleDir)))];
  if (dirs.length > 1) return { kind: 'unclear', why: `the Claude Code processes above this command are for more than one role folder (${claims.map((c) => `${c.roleDir}, process ${c.pid}, by ${c.via}`).join('; ')}): one session inside another, so the role is not clear` };
  if (dirs.length === 1) {
    // the nearest one that says it: the session this command belongs to
    const c = claims[0];
    const p = placed(c.marker, c.roleDir);
    // misplaced, marker: a role session whose folder no longer matches its project (a team.json that does not load or
    // no longer lists it), for a caller that says what to restore (operator.js)
    if (p.problem) return { kind: 'unclear', why: `the role marker ${c.file} is not that folder's own: ${p.problem}`, misplaced: true, marker: c.marker };
    // this command's own unit, when it is a role session's, is that instance's (host-manager.js roleUnitName,
    // lib/team-revive.js scopedCommand): a session started detached inside another role's unit stays in that unit
    if (inSessionUnit && !unitIsFor(unit, c.marker.instance, p.roleId)) return { kind: 'unclear', why: `this command runs in ${unit}, the unit of another role session, and the Claude Code process ${c.pid} above it is for ${c.marker.instance}` };
    return { kind: 'role', instance: c.marker.instance, roleId: p.roleId, roleDir: c.roleDir, projectRoot: c.marker.project_root, team: p.team, marker: c.marker, file: c.file, pid: c.pid, via: c.via, env: c.env || null, ...(unit ? { unit } : {}) };
  }
  // unit and pids let the unit's own start command be told from a detached one (host-manager.js run-session):
  // the start command is the unit's main process or under it, a detached command is not
  if (inSessionUnit) return { kind: 'unclear', unit, noSessionInUnit: true, pids: [procs.self, ...chain.map((p) => p.pid)], why: `this command runs in ${unit}, the unit of a role session, and no role session is above it: it was started detached from its session` };
  if (!complete) return unknown(`${boundary}, so a session above it cannot be seen`);
  // That no role session is above is what a session hiding itself would show. Inside a user namespace a command
  // can lay other processes' entries over those above it and over its own unit (a mount namespace needs no right
  // there), so there it is not concluded.
  if (typeof procs.ownUserNs === 'function' && procs.ownUserNs() !== false) return unknown('this command runs in a user namespace of its own, where what /proc shows above it can be put there by the command, so that no role session is above it is not taken from it');
  if (sessions.length) return { kind: 'plain', pid: sessions[0].pid };
  return { kind: 'none' };
}

// { root, team, roleId, instance, actor, roleDir } as lib/gate-context.js whoAmI gives it, from a role identity
const whoOf = (id) => ({ root: id.projectRoot, team: id.team, roleId: id.roleId, instance: id.instance, actor: sessionActor(id), roleDir: id.roleDir });

// The role variables as the session has them, rebuilt from the identity: code further down that still reads them
// (prepare-role's caller check, plugin-local's folder check) then judges the session that really runs.
const roleEnv = (env, id) => ({ ...env, DELIVERY_ROLE: id.instance, DELIVERY_ROLE_ID: id.roleId, DELIVERY_ROLE_DIR: id.roleDir, DELIVERY_PROJECT_ROOT: id.projectRoot });

// The actor a role session's records are written under: the BEADS_ACTOR its own process was started with
// (prepare-role writes it into the role folder's settings), else its marker's. Never the command's own variable.
const sessionActor = (id) => (id.env && typeof id.env.BEADS_ACTOR === 'string' && id.env.BEADS_ACTOR ? id.env.BEADS_ACTOR : id.marker.actor || null);

// How a decision that needs the caller's role takes it, from an identity: { role: id } (a role session runs the
// command: its role, whatever the command says), { refused: why } (a session is above and its role cannot be
// established, or the processes cannot be read while the command names a role), or { outside: true, said } (no role
// session runs it: the command's own environment and directory are never a role; said is what they claim, if
// anything, for a caller that refuses on it).
// DELIVERY_ROLE_DROPPED=1 on the command takes the role away (it can only refuse): verify-run.js runs a check step that
// is not marked --as-role with it, so the step, a descendant of the Reality Checker's session, writes nothing in its name.
const DROPPED = 'DELIVERY_ROLE_DROPPED';
function judge(id, cwd, env) {
  if (id.kind === 'role' && env[DROPPED] === '1') return { refused: `this command was started with its role dropped (${DROPPED}=1: a check step verify-run.js runs without --as-role), so it acts for no role`, dropped: true };
  if (id.kind === 'role') return { role: id };
  if (id.kind === 'unclear') return { refused: id.why };
  const said = signs(cwd, env);
  if (said && id.kind === 'unknown') return { refused: `${said}, and whether a role session runs this command cannot be read (${id.why}); a role is never taken from a command's environment or directory` };
  return { outside: true, said };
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

module.exports = { identify, isSession, markerAt, placed, whoOf, roleEnv, signs, judge, DROPPED, sessionActor, unitIsFor, trustedEnv, linuxProcs, darwinProcs, realProcs, defaultProcs, useProcsForTests, SESSION_UNIT, HOST_INITS, PLAIN_NAME, JOB_KEYS };

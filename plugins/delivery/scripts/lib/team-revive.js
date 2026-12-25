// scripts/lib/team-revive.js — brings a product team's missing role sessions back on the links the owner
// follows (dec-chief-of-staff-000279).
//
// After a network loss the role sessions the owner follows in the Claude app through Remote Control
// dropped, and the watchdog only brought work back as headless `claude --resume -p` wakes: the owner's
// links stayed gone until the owner restarted each one. The decision: when a product has work in
// flight and its team is not running, the team is started, with no step from the owner. So for each
// role instance on this host whose role directory has no open session, this starts
// `claude remote-control` there, detached; with the Remote Control session id last recorded for that
// directory it reattaches (`--session-id`), so the link the owner follows comes back.
//
// Where the Remote Control session id comes from (claude 2.1.318, read on a real host, undocumented):
//   - <config>/projects/<dir as claude names it>/bridge-pointer.json, written by `claude remote-control`
//     for the directory it serves: { sessionId: "session_...", environmentId, pid, procStart }. It is
//     what `remote-control --continue` reads, and it stays after the server exits.
//   - <config>/sessions/<pid>.json, one per open session (what `claude agents` reads): a Remote
//     Control session carries bridgeSessionId, the same "session_..." id.
// Either can change form in a later claude: unreadable is "no id", and the start is then a new session.
//
// Facts in, plan out: the reads and the spawn are the script's (scripts/team-revive.js), injected, so
// every rule here runs in a test with no claude, bd or gh.
const fs = require('fs');
const os = require('os');
const path = require('path');
const WD = require('./watchdog.js');
const SN = require('./session-name.js');
const M = require('./manifest.js');
const OS = require('./one-session.js');
const PV = require('./plugin-version.js');

const LEDGER = 'revive.ndjson';
const ledgerFile = (root) => path.join(root, WD.REL, LEDGER);
// one start per instance an hour and six a day, the wake's own caps: a session that dies at once
// (no login, a bad flag) is retried hourly, never in a loop
const START_EVERY_MS = WD.WAKE_EVERY_MS;
const DAILY_CAP = WD.DAILY_CAP;
const DAY = 24 * 3600e3;
// a started process that exits this soon after its start crashed at its start (a Bun abort at a cgroup's
// task limit, a refused flag, no login): the pass waits this long and records it failed, never started
const SETTLE_MS = 60e3;
// Each role session runs in its own systemd user scope, never in the cgroup of what started it. Started
// from the host job's service, a session inherited that service's cgroup: its TasksMax (600) was shared by
// every role, so starting eight at once aborted all eight (2026-11-08), and the oneshot service never
// ended while its cgroup held them, so its timer never fired again. A scope of its own takes the session
// out of the starter's cgroup and gives it its own limits, the ones the owner's manual starts used.
const SCOPE_LIMITS = ['TasksMax=1000', 'MemoryMax=3G'];
const unitPart = (x) => String(x || '').replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 64) || 'role';
// The command that starts bin args for instance: under `systemd-run --user --scope` when systemdRun (its
// path, or null where there is none: macOS, no user manager) is given, else bin args as they are.
// at: the start's time, so each start's scope has its own unit name.
function scopedCommand(bin, args, { instance, at, systemdRun = null } = {}) {
  if (!systemdRun) return { bin, args, unit: null };
  const unit = `delivery-role-${unitPart(instance)}-${String(ms(at) > 0 ? ms(at) : Date.now())}`;
  return { bin: systemdRun, args: ['--user', '--scope', '--quiet', '--collect', `--unit=${unit}`, ...SCOPE_LIMITS.flatMap((l) => ['-p', l]), '--', bin, ...args], unit };
}
// the modes `claude remote-control --permission-mode` takes on claude 2.1.318: its help lists acceptEdits,
// auto, bypassPermissions, default, dontAsk, plan, and its parser takes acceptEdits, auto, bypassPermissions,
// manual, dontAsk, plan. Only the five both agree on are passed: "default" (the help's) and "manual" (the
// parser's) are claude's own default mode, which a start gets by sending no --permission-mode at all
// (team-revive.test.js pins this to the quoted help).
const RC_MODES = ['acceptEdits', 'auto', 'bypassPermissions', 'dontAsk', 'plan'];
const RC_DEFAULT_MODES = ['default', 'manual'];
// A new start is a Remote Control server that stays up: same-dir keeps serving after its session completes
// (claude 2.1.318 archives the session and returns to idle), where --spawn session exits with it and the role
// is gone after one task. Capacity 1: one session in a role directory at a time, never a second link.
const STAY_UP = ['--spawn', 'same-dir', '--capacity', '1'];
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
// the host manager's own session unit (host-manager.js install; lib/host-manager.js UNIT)
const HOST_MANAGER_UNIT = 'delivery-host-manager.service';
const ms = (x) => { const t = Date.parse(x); return Number.isNaN(t) ? -Infinity : t; };

// this host's name as team.json names hosts: DELIVERY_HOST (a role session and the macOS job carry it),
// else the machine's short hostname, as start.js names the host it sets up
const hostOf = (env = process.env, hostname = os.hostname()) => String(env.DELIVERY_HOST || String(hostname || '').split('.')[0] || '');
const configDirOf = (env = process.env, home = os.homedir()) => env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
// claude keeps a directory's state under projects/ with every character but a letter or digit made "-"
// (a path over 200 characters is shortened with a hash there: not read, so such a directory has no id)
const projectKey = (dir) => path.resolve(dir).replace(/[^a-zA-Z0-9]/g, '-');

function readJson(file) {
  let j = null;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { return null; }
  return j && typeof j === 'object' ? j : null;
}

// the Remote Control session claude last recorded for a directory, or null
function pointerOf(configDir, dir) {
  const j = readJson(path.join(configDir, 'projects', projectKey(dir), 'bridge-pointer.json'));
  return j && ID_RE.test(String(j.sessionId || '')) ? { sessionId: j.sessionId, pid: Number(j.pid) || null } : null;
}

// The systemd user unit that serves a role directory, or null: a service in ~/.config/systemd/user whose
// WorkingDirectory= is that directory and whose ExecStart= runs `claude remote-control`. Some owners run a
// role as a unit of their own, which restarts it and keeps its link; a start or a restart here in a scope
// of its own would be a second session beside the unit's (and the unit would bring its own back), so for
// such a role the unit is the only start path. Shared by every start and restart path (and by what builds
// on it), so they all agree on which roles a unit serves. dir: the unit directory (a test's); readdir and
// readFile: a test's reads.
const unitDirOf = (home = os.homedir()) => path.join(home, '.config', 'systemd', 'user');
const unquote = (x) => x.replace(/^["']|["']$/g, '');
// systemd's specifiers in a unit line: %h is the user's home, %% one %, any other is left as written
const specifiers = (x, home) => String(x).replace(/%(.)/g, (m, c) => (c === '%' ? '%' : c === 'h' ? home : m));
// An ExecStart line as systemd splits it: its prefixes (-, @, +, !, :) dropped, then words, a quoted one
// whole ("Chief of Staff" is one word), each with its specifiers read
function execWords(execStart, home) {
  const line = String(execStart || '').trim().replace(/^[-@+!:]+/, '');
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(line))) out.push({ word: specifiers(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3], home), quoted: m[3] === undefined });
  return out;
}
function runsRemoteControl(execStart, home = os.homedir()) {
  // an /usr/bin/env in front of claude is allowed; remote-control is the subcommand, not a quoted value
  const words = execWords(execStart, home);
  const k = words.findIndex((w) => path.basename(w.word) === 'claude');
  return k >= 0 && words.slice(k + 1).some((w) => w.word === 'remote-control' && (!w.quoted || k + 1 === words.indexOf(w)));
}
// The plugin's own role unit (host-manager.js unitFiles and roleUnitFiles) runs `host-manager.js
// run-session`, which starts claude remote-control by the plugin's rules: that command is what makes a
// unit the plugin's, so a host manager unit installed before this check existed is the plugin's too.
function runsRoleSession(execStart, home = os.homedir()) {
  const words = execWords(execStart, home).map((w) => w.word);
  const k = words.findIndex((w) => path.basename(w) === 'host-manager.js');
  return k >= 0 && words[k + 1] === 'run-session';
}
// A WorkingDirectory as systemd reads it: a leading - (missing is no error) dropped, ~ the home, and the
// specifiers read (%h/workspaces/... on a real host's hand-written unit)
function workingDir(value, home) {
  let d = unquote(String(value).trim().replace(/^-/, ''));
  if (d === '~' || d.startsWith('~/')) d = home + d.slice(1);
  return specifiers(d, home);
}
// Whether a unit is enabled and whether it is active, from `systemctl --user is-enabled` and `is-active`
// (reads only): true, false, or null when the answer is not one systemd gives for a known unit.
const ENABLED = /^(enabled|enabled-runtime|static|linked|linked-runtime|alias|indirect|generated|transient)$/;
const ACTIVE = /^(active|activating|reloading|deactivating|refreshing)$/;
function unitActivity(unit, exec) {
  const read = (sub) => {
    try { return String(exec('systemctl', ['--user', sub, unit]) || '').trim().split('\n')[0]; } catch (err) { return String((err && err.stdout) || '').trim().split('\n')[0]; }
  };
  const en = read('is-enabled');
  const ac = read('is-active');
  return { enabled: ENABLED.test(en) ? true : /^(disabled|masked|masked-runtime)$/.test(en) ? false : null, active: ACTIVE.test(ac) ? true : /^(inactive|failed)$/.test(ac) ? false : null };
}
const realExec = (c, a) => require('child_process').execFileSync(c, a, { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] });
// Every user service that serves a role directory: [{ unit, written }], written true for the plugin's own
// (runsRoleSession), false for one someone else wrote (its ExecStart runs claude remote-control itself).
// A role directory two of them serve has two start paths; the plugin never edits, starts, stops, restarts
// or disables the one it did not write: it names it (start.js --check) and starts nothing for that role.
// A unit the plugin did not write that systemd says is neither enabled nor active (the owner stopped and
// disabled it, as --check's fix says) no longer serves the directory, though its file stays on disk; an
// answer that is not known counts as serving. The plugin's own unit rests inactive between its runs by
// design, so it stays the start path. exec: the systemctl the state is read with (a test's); without it,
// the state is read only for the user's own unit directory, the one systemctl --user loads, never for a
// directory systemd does not know (a test's).
function servingUnits(roleDir, { home, dir = unitDirOf(home), readdir = fs.readdirSync, readFile = (f) => fs.readFileSync(f, 'utf8'), exec } = {}) {
  if (!roleDir) return [];
  const h = home || os.homedir();
  let names = [];
  try { names = readdir(dir).filter((f) => /\.service$/.test(f)).sort(); } catch (err) { return []; }
  const want = path.resolve(roleDir);
  const sd = exec || (path.resolve(dir) === path.resolve(unitDirOf()) ? realExec : null);
  const out = [];
  for (const f of names) {
    let body = '';
    try { body = readFile(path.join(dir, f)); } catch (err) { continue; }
    const wd = /^WorkingDirectory=(.+)$/m.exec(body);
    if (!wd) continue;
    const d = workingDir(wd[1], h);
    if (!path.isAbsolute(d) || path.resolve(d) !== want) continue;
    const execs = [...body.matchAll(/^ExecStart=(.*)$/gm)].map((x) => x[1]);
    if (execs.some((x) => runsRoleSession(x, h))) out.push({ unit: f, written: true });
    else if (execs.some((x) => runsRemoteControl(x, h))) {
      const st = sd ? unitActivity(f, sd) : { enabled: null, active: null };
      if (st.enabled === false && st.active === false) continue;
      out.push({ unit: f, written: false });
    }
  }
  return out;
}
// The fix for a unit the plugin did not write, the same in start.js --check and in every reply that names
// it: the owner stops and disables it (its file may stay: a unit neither enabled nor active no longer
// serves), then the plugin's own start path takes over. The plugin never does either step itself.
function unitFix(units, { role, root } = {}) {
  const stop = units.map((u) => `stop and disable ${u} (systemctl --user disable --now ${u}; the plugin never changes it)`).join(', and ');
  const then = role === 'chief-of-staff' && root ? `then install the plugin's own: node ${path.join(root, '.delivery', 'bin', 'delivery.js')} host-manager.js install-role --project ${root}` : 'then the team\'s start pass starts the role in a scope of its own';
  return `${stop}, ${then}`;
}

// The unit that serves a role directory, or null: one the plugin did not write first (it is what a start
// here would collide with), else the plugin's own.
function remoteControlUnitFor(roleDir, opts = {}) {
  const all = servingUnits(roleDir, opts);
  const hand = all.find((u) => !u.written);
  return (hand || all[0] || {}).unit || null;
}
// What gather's unitOf gives assess: { unit, written, hand: [units not the plugin's], own: [the plugin's] }
// or null when no unit serves the directory.
function unitServing(roleDir, opts = {}) {
  const all = servingUnits(roleDir, opts);
  if (!all.length) return null;
  const hand = all.filter((u) => !u.written).map((u) => u.unit);
  const own = all.filter((u) => u.written).map((u) => u.unit);
  return { unit: hand[0] || own[0], written: !hand.length, hand, own };
}

// the open sessions' own files that name a Remote Control session: [{ sessionId, cwd, bridgeSessionId, pid }]
function bridgeSessions(configDir) {
  let names = [];
  try { names = fs.readdirSync(path.join(configDir, 'sessions')).filter((f) => /^\d+\.json$/.test(f)); } catch (err) { return []; }
  const out = [];
  for (const f of names) {
    const j = readJson(path.join(configDir, 'sessions', f));
    if (j && ID_RE.test(String(j.bridgeSessionId || ''))) out.push({ sessionId: j.sessionId || null, cwd: j.cwd || null, bridgeSessionId: j.bridgeSessionId, pid: j.pid || null });
  }
  return out;
}

// A session started under Remote Control (its environment says so: CLAUDE_CODE_ENVIRONMENT_KIND=bridge,
// read from a real Remote Control session) learns its Remote Control id at its start: its own session
// file when claude has written the id there, else the pointer the server wrote for its directory.
// Any other session gets null and the roster keeps what it had.
function remoteSessionOf({ env = process.env, sessionId, roleDir, configDir = configDirOf(env) } = {}) {
  if (env.CLAUDE_CODE_ENVIRONMENT_KIND !== 'bridge') return null;
  const own = sessionId ? bridgeSessions(configDir).find((s) => s.sessionId === sessionId) : null;
  if (own) return own.bridgeSessionId;
  const p = roleDir ? pointerOf(configDir, roleDir) : null;
  return p ? p.sessionId : null;
}

// the starts this host made, oldest first; a torn last line (a write cut short) is skipped
function ledger(root) {
  let text = '';
  try { text = fs.readFileSync(ledgerFile(root), 'utf8'); } catch (err) { return []; }
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let r = null;
    try { r = JSON.parse(line); } catch (err) { r = null; }
    if (r && typeof r === 'object') rows.push(r);
  }
  return rows;
}
// One start pass at a time per project: the Chief of Staff's `team-revive.js start` and the host job's
// pass both go through revive(start), and two passes within seconds would each read a ledger without the
// other's start and open two links in one directory. An exclusive lock file ('wx') beside the ledger
// holds { pid, at }; a lock whose mtime is older than LOCK_STALE_MS, or whose pid no longer runs, is a pass
// that died, and is broken. A pass can run for minutes (every settle waits SETTLE_MS, one per unit start or
// restart and one for the spawned starts), so a live pass refreshes its lock's mtime before and after each
// settle (refresh): its lock never ages past one settle and the work between two, well under the limit,
// however many settles the pass holds. Held: { held: { pid } }; taken: { release, refresh }.
const LOCK = 'revive.lock';
const lockFile = (root) => path.join(root, WD.REL, LOCK);
const LOCK_STALE_MS = 2 * 60e3;
function pidRuns(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}
function startLock(root, { clock = Date.now, now = clock(), runs = pidRuns } = {}) {
  const file = lockFile(root);
  WD.ensureDir(root);
  for (let attempt = 0; attempt < 2; attempt++) {
    let fd = null;
    try { fd = fs.openSync(file, 'wx'); } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let holder = null;
      let age = 0;
      try { age = now - fs.statSync(file).mtimeMs; holder = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { /* not written yet, or gone */ }
      const pid = holder && Number(holder.pid);
      // a lock whose content is not written yet is judged by its age alone
      if (age > LOCK_STALE_MS || (pid && !runs(pid))) { try { fs.unlinkSync(file); } catch (e) { /* another pass broke it first */ } continue; }
      return { held: { pid: pid || null } };
    }
    const token = `${process.pid}-${now}-${Math.random().toString(36).slice(2)}`;
    try { fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date(now).toISOString(), token })); } finally { fs.closeSync(fd); }
    // the lock's age is its mtime against the clock that judges it
    try { fs.utimesSync(file, now / 1000, now / 1000); } catch (e) { /* judged by its creation time */ }
    return {
      // a pass still running: its lock's mtime is now, so it is not judged stale while it settles
      refresh() {
        try {
          if (JSON.parse(fs.readFileSync(file, 'utf8')).token !== token) return;
          const t = clock() / 1000;
          fs.utimesSync(file, t, t);
        } catch (e) { /* gone or broken: the pass ends without it */ }
      },
      release() {
        // only our own lock: one broken as stale and taken by another pass is that pass's
        try { if (JSON.parse(fs.readFileSync(file, 'utf8')).token === token) fs.unlinkSync(file); } catch (e) { /* gone already */ }
      },
    };
  }
  return { held: { pid: null } };
}

function record(root, row) {
  WD.ensureDir(root);
  WD.rotate(ledgerFile(root));
  fs.appendFileSync(ledgerFile(root), `${JSON.stringify(row)}\n`);
  return row;
}

// The mode a started session runs in: team.json permission_mode, as for a wake; auto, start.js's default,
// when the team has none. default or manual is claude's own default: no mode flag ({ mode: null }). Any
// other mode Remote Control does not take is no start, with the reason: a session must never run with
// more than the owner chose, and claude exits on a mode it refuses.
function modeOf(team) {
  const m = team && team.permission_mode;
  if (m === undefined) return { mode: 'auto' };
  if (RC_DEFAULT_MODES.includes(m)) return { mode: null };
  return RC_MODES.includes(m) ? { mode: m } : { skip: `team.json permission_mode "${String(m).slice(0, 40)}" is not one Remote Control takes (${RC_MODES.join(', ')})` };
}

// The restarts that moved a session onto a version it had not run, and took effect: they use up neither the day's
// starts nor the hour between two. The caps are there for a session that crashes and comes back in a loop; counted,
// five releases in one day left a session on the old version until the next day, and mixed versions are never allowed.
// It cannot hide a loop: a version is counted out once, only when the restart left another version, no 'failed' row
// names it, and the session was then seen on that version: by the session open now (running) or by a later restart
// that found it there (its `from`). A restart with no such proof counts, as every start does. The hour is waived only
// for a session now on an older version: the owner's restart of a current one still waits for it.
// starts: the instance's start rows, oldest first; rows: the whole ledger.
function moves(starts, rows, running = null) {
  return new Set(starts.filter((r, n) => r.type === 'restart' && r.to && r.from !== r.to
    && !starts.slice(0, n).some((x) => x.to === r.to || x.from === r.to)
    && !(rows || []).some((x) => x.type === 'failed' && x.instance === r.instance && x.start_at === r.at)
    && (running === r.to || starts.slice(n + 1).some((x) => x.from === r.to))));
}

// A role session still open on an older plugin than the installed one (delivery-plugin-planning-hjx.1.6.7).
// Claude Code loads a plugin's hooks when a session starts, so a session that was running when a new
// version was installed keeps the old version's lane (its hooks judge every command against the old
// roles and groups) for as long as it runs; the watchdog's fresh wakes only reach a session that is not
// open. Such a session is restarted on the installed version: its Remote Control server is stopped while
// the session is idle between turns, and a new server reattaches the same Remote Control session
// (--session-id), so the owner's link and the conversation come back, now under the installed hooks.
// Which version it runs: what its start recorded in the roster (roster.js plugin_version), only when the
// roster names this very session; another session's version says nothing about this one.
// null when it is not stale; else { version, installed, server, remoteId, args } with skip or held when
// it is not restarted now, and why.
// forced (the owner's restart of the team, host-manager.js): the session is a restart target even on the installed
// version; every other rule below still holds (idle, its server, its recorded link, the caps). unit: the
// user unit that serves its role directory (remoteControlUnitFor); such a session is restarted only
// through that unit (by any pass but one run inside that very session), never stopped and started again in a scope here.
// f.asked: the owner asked for this pass (host-manager.js restart), so no session of it waits for a background run.
// st.busy: the status that holds it (not idle between turns).
// served: unitServing's { hand, own } (or a unit's name, taken as one the plugin did not write). The plugin
// restarts only a unit it wrote: one it did not write is named with its fix and never restarted, stopped
// or started, and with both on one directory neither is restarted.
function staleOf(f, { e, open, starts, last, t, team, name, instance = null, id = instance, same, forced = false, unit = null, served = null, role = null, roleDir = null }) {
  // the roster's version is what the session registered; a process started after the install loaded the installed hooks
  // the version it loaded, from the folder's install history at the time its process began (f.loadedVersion,
  // lib/team-versions.js): a version, PV.OLDER_UNRECORDED (began before the current install, version never
  // recorded) or null (not known). The roster's plugin_version is what a session registered, never what it
  // loaded, so it decides "older" only where the history knows nothing and its number is never shown then.
  const sameSession = Boolean(e.session_id && e.session_id === open.sessionId);
  const L = f.loadedVersion ? f.loadedVersion(roleDir, open) : undefined;
  let version = null;
  let older;
  if (L === PV.OLDER_UNRECORDED) older = Boolean(f.installed);
  else if (typeof L === 'string') { version = L; older = Boolean(f.installed && PV.compare(L, f.installed) === -1); }
  else {
    older = Boolean(f.installed && sameSession && PV.compare(e.plugin_version, f.installed) === -1 && !(f.loadedInstalled && f.loadedInstalled(roleDir, open.pid)));
    if (L === undefined) version = sameSession ? e.plugin_version || null : null;
  }
  if (!older && !forced) return null;
  const hand = served && typeof served === 'object' ? served.hand || [] : unit ? [unit] : [];
  const own = served && typeof served === 'object' ? served.own || [] : [];
  const st = { version, ...(older && !version ? { olderUnrecorded: true } : {}), installed: f.installed || null, session: open.sessionId, pid: open.pid || null, server: null, remoteId: null, skip: null, held: null, ...(forced ? { forced: true } : {}), ...(!hand.length && own.length ? { unit: own[0] } : {}) };
  const bridge = (f.bridges || []).find((s) => same(s.cwd) && (!s.sessionId || s.sessionId === open.sessionId));
  st.remoteId = bridge ? bridge.bridgeSessionId : null;
  const m = modeOf(team);
  st.mode = m.mode || null;
  if (hand.length) {
    const both = own.length ? `; the plugin's own ${own.join(', ')} serves it too: two start paths for one role directory, so neither is restarted` : '';
    st.skip = `served by ${hand.join(', ')}, which the plugin did not write; not restarted: ${unitFix(hand, { role, root: f.root })}${both}`;
  } else if (own.length) {
    // the plugin's own unit has its own command and its own link: no server to stop, no argv to build
    // restarted through that unit, idle only and within the caps below; never the session that runs this pass
    if (f.callerInstance && f.callerInstance === instance) st.skip = `this pass runs inside it (it is served by ${own[0]}), so it is not restarted from here; a pass outside it, the watchdog's, restarts it through that unit when it is idle`;
  } else {
    const server = f.serverOf ? f.serverOf(open.pid) : null;
    if (server && server.unreadable) st.held = `the process list could not be read, so its Remote Control server is not known (${server.unreadable})`;
    else if (!server || !server.pid) st.skip = 'it does not run under a Remote Control server this host started, so it is not stopped here; it runs the installed plugin from its next start';
    else if (server.self) st.skip = 'this pass runs inside it, so it is not stopped from here; the host job restarts it';
    else if (!st.remoteId) st.skip = 'no Remote Control session id is recorded for it, so a restart would give the owner a new link';
    else if (m.skip) st.skip = m.skip;
    if (server && server.pid) st.server = server.pid;
  }
  // the read just before the stop finds the session by its id
  if (!st.skip && !st.held && !open.sessionId) st.skip = 'the session list gives it no session id, so it cannot be read again just before a stop';
  if (st.skip || st.held) return st;
  // a restart onto this version that did not take (the session still records the older one since) is
  // not tried again: a loop of stops would cost the owner the link each hour
  // a unit restart whose session it meant to replace is still the one open did not take (the unit's
  // run-session found it live and exited 3): it is not a restart onto this version, so it holds nothing
  // beyond the start caps, and a later pass tries again
  // nor is one made before the folder was prepared for this version: it brought the older brief and settings back
  const prepared = (f.prepared && roleDir && f.prepared(roleDir)) || {};
  const tried = starts.filter((r) => r.type === 'restart' && r.to === f.installed && !(Number.isFinite(prepared.at) && ms(r.at) < prepared.at) && !(r.via === 'unit' && r.from_session && r.from_session === open.sessionId));
  const lastTry = tried[tried.length - 1];
  // any restart made onto this version, taken or not: under the owner's pause it is made once (assess), where
  // without the pause a later pass tries again within the caps. One that failed to be made (a restart-failed row:
  // systemctl answered with an error) is not such a restart: it used up the version's one attempt, and one
  // passing error of the service manager then left the session on the older plugin for as long as the pause
  // held. It is held by the caps below like any start: one an hour, and the day's cap.
  const made = starts.filter((r) => r.type === 'restart' && r.to === f.installed && !(Number.isFinite(prepared.at) && ms(r.at) < prepared.at));
  if (made.length) st.triedAt = made[made.length - 1].at;
  const moved = moves(starts, f.rows, version);
  const bg = open.status === 'idle' ? runsHold(f, { instance: id, roleDir, open, last, t }) : {};
  if (older && !forced && prepared.version && PV.compare(prepared.version, f.installed) === -1) st.held = `its folder is prepared with ${prepared.version}, so a restart would bring that back; it is restarted once the upgrade has prepared the folder for ${f.installed}`;
  else if (older && lastTry && seenBy(f, id, e).at > ms(lastTry.at)) st.held = `restarted ${WD.clock(ms(lastTry.at))} onto ${f.installed}, and it still runs ${st.version || 'an older version (not recorded)'}; not tried again`;
  else if (open.status !== 'idle') { st.busy = open.status || 'busy'; st.held = `it is ${st.busy}; it is restarted only when idle between turns`; }
  else if (bg.why && !forced && !f.asked) { st.held = bg.why; st.waits = bg; }
  // a start or restart whose unit or process was down within the settle window (a 'failed' row names it)
  // does not hold the hour: it is retried at the next pass, and the daily cap below still counts it
  else if (last && !(older && moved.has(last)) && !(f.rows || []).some((r) => r.type === 'failed' && r.instance === last.instance && r.start_at === last.at) && t - ms(last.at) < START_EVERY_MS) st.held = `started ${WD.clock(ms(last.at))}; the next start is after ${WD.clock(ms(last.at) + START_EVERY_MS)} (one start an hour)`;
  else if (starts.filter((r) => !moved.has(r) && t - ms(r.at) < DAY).length >= DAILY_CAP) st.held = 'started the most times a day allows';
  if (!unit) st.args = ['remote-control', '--name', name, '--session-id', st.remoteId, ...(st.mode ? ['--permission-mode', st.mode] : [])];
  return st;
}

// What a session left going in the background, read before a restart stops it: the turn has ended, the run has not, and
// a restart cuts it off (one left a role's deliberate test error in its source). A restart for an update waits for it,
// up to RUN_WAIT_MS from the install, so versions do not stay mixed; the first wait's bound holds across the updates
// that follow it (its restart-waits row). A watch.js wait loses nothing and is not waited for.
// f.runsOf(roleDir, open): { runs } | { unread: why }; f.installedAt(roleDir): ms or null.
// -> { why, until, first } to wait, or {}; cut: what a stop now cuts off; unread: why that is not known
const RUN_WAIT_MS = 2 * 3600e3;
function runsHold(f, { instance, roleDir, open, last, t }) {
  const got = f.runsOf ? f.runsOf(roleDir, open) : { runs: [] };
  if (!got.runs) return { unread: got.unread };
  const began = Number(open.startedAt) || -Infinity;
  const left = got.runs.filter((r) => !r.wait && r.at >= began);
  const going = left.filter((r) => r.until > t);
  const out = { cut: left.filter((r) => r.until > t || !r.limited).map((r) => r.what) };
  if (!going.length) return out;
  const first = (f.rows || []).find((r) => r.type === 'restart-waits' && r.instance === instance && r.session === open.sessionId && !(last && ms(r.at) < ms(last.at)));
  const since = f.installedAt ? f.installedAt(roleDir) : null;
  const until = Math.min(first ? ms(first.until) : Infinity, (Number.isFinite(since) ? since : t) + RUN_WAIT_MS);
  if (t >= until) return out;
  return { ...out, until, first: !first, why: `it is idle, and it left this going in the background: ${going.map((r) => r.what).join('; ')} (since ${WD.clock(Math.min(...going.map((r) => r.at)))}); it is restarted when that ends, or at the first pass after ${WD.clock(until)}` };
}

// When a role's Remote Control session last wrote, from its transcripts: no role registers any more, so the roster's
// own last_seen stands still. A reattached session writes to its transcript as it joins, before any turn. A wake's
// session (claude -p) is not the one a start brings up, so its transcript is passed over; one resumed in the same
// transcript hides a join that had no turn yet, so then only a turn from before the wake is known.
// -> (instance) => { at: ms or -Infinity, unread: why it is not known whether anything was written since, or null }
function ownWrite(file, at) {
  const last = (WD.tailRows(file) || []).filter((r) => r.entrypoint).pop();
  if (!last || last.entrypoint !== 'sdk-cli') return { at };
  try {
    const own = fs.readFileSync(file, 'utf8').split('\n').filter((l) => /"entrypoint":"(?!sdk-cli")/.test(l)).pop();
    return own ? { at: ms(JSON.parse(own).timestamp), hidden: 'a wake wrote to the same transcript after it' } : null;
  } catch (err) { return { at: -Infinity, hidden: 'its transcript could not be read' }; }
}
function lastSeen(root, team, { live, env = process.env, config } = {}) {
  const RO = require('./roster.js');
  const at = config ? { ...env, CLAUDE_CONFIG_DIR: config } : env;
  let now = {};
  let was = {};
  let why = null;
  try { was = RO.readRoster(root).instances || {}; now = RO.current(root, { team, live, env: at }).instances || {}; } catch (err) { why = String(err.message || err).split('\n')[0]; }
  return (instance) => {
    const e = now[instance] || {};
    const files = new Set(typeof e.transcript_path === 'string' ? [e.transcript_path] : []);
    for (const d of e.role_dir ? RO.transcriptDirs(e.role_dir, at) : []) { try { for (const n of fs.readdirSync(d)) if (n.endsWith('.jsonl')) files.add(path.join(d, n)); } catch (err) { /* none there; an unreadable one is e.unread */ } }
    const byTime = [...files].flatMap((file) => { try { return [{ file, at: fs.statSync(file).mtimeMs }]; } catch (err) { return []; } }).sort((a, b) => b.at - a.at);
    let seen = -Infinity;
    let hidden = null;
    let none = true;
    // the latest over all of them: a file holds nothing later than its own time, so the older ones are left unread
    for (const x of byTime) {
      if (x.at <= seen) break;
      const own = ownWrite(x.file, x.at);
      if (!own) continue;
      none = false;
      if (Number.isFinite(own.at)) seen = Math.max(seen, own.at);
      hidden = hidden || own.hidden || null;
    }
    return { at: Math.max(seen, ms((was[instance] || {}).last_seen)), unread: why || e.unread || (none ? 'no transcript of its own was found' : hidden) };
  };
}
const seenBy = (f, instance, e) => (f.seen ? f.seen(instance) : { at: Number.isFinite(ms(e.last_seen)) ? ms(e.last_seen) : -Infinity, unread: null });

// Which recorded Remote Control session a start reattaches: remoteId (from claude's pointer, else the
// roster), the instance's earlier starts (rows with session_id), seen: when its session last wrote (lastSeen),
// and gone: the last start exited at once. A link is dropped on evidence, never on a guess:
//   - a reattach whose session never joined (its start exited at once, or two in a row after which nothing
//     was written, the first more than SILENT_FOR_MS ago: a network outage ends starts too, and is over by then) is
//     not tried again: the owner gets a new link rather than none (staleId);
//   - one that left no trace otherwise may have joined: the link is kept (unsure);
//   - a reattach is claude's single-session mode ("exits when complete": --session-id takes no --spawn),
//     so one that joined has ended after its task; reattaching that link again would end the same way,
//     so the role then gets a server that stays up (STAY_UP), on a new link (endedId).
// -> { remoteId, unsure? } to reattach, or { remoteId: null, staleId | endedId } for a new server that stays up
const SILENT_FOR_MS = 30 * 60e3;
function linkFor(remoteId, starts, seen, gone, t) {
  if (!remoteId) return { remoteId: null };
  const last = starts[starts.length - 1] || null;
  if (last && last.session_id === remoteId && !(seen.at > ms(last.at))) {
    const before = starts[starts.length - 2];
    const twice = Boolean(before && before.session_id === remoteId && !(seen.at > ms(before.at)) && !seen.unread && t - ms(before.at) > SILENT_FOR_MS);
    return gone || twice ? { remoteId: null, staleId: remoteId } : { remoteId, unsure: true };
  }
  if (starts.some((r) => r.session_id === remoteId)) return { remoteId: null, endedId: remoteId };
  return { remoteId };
}

// What there is to bring back, and what holds it.
// facts: { now, host, team, roster (instances), live: [{cwd,sessionId,name}] | null, bridges, pointer(dir),
//   defaultDir(instance), exists(dir), inProgress: [bead] | { unreadable }, prs: [{number, headRefName}] |
//   { unreadable }, messages: inbox.pending(), handoffs: handoff.pending(), paused: bool | { unreadable },
//   rows: ledger rows, alive(pid), installed: the installed plugin version, serverOf(pid): the Remote
//   Control server a session runs under, { pid, self } | null | { unreadable }, unitOf(dir): the user unit
//   that serves a role directory or null (remoteControlUnitFor), force: [instance] the owner asked to
//   restart although they may run the installed plugin (host-manager.js restart), or none,
//   one: the one instance a caller named (team-revive.js start --only): nothing else is read or started, and no
//   work in flight is asked for. That rule is for a pass that decides by itself whom to start; here somebody
//   named the role, and a role is first started before it has any work. Everything else that holds a start holds it }
function assess(f) {
  const team = f.team;
  const out = { host: f.host, team: (team && SN.teamTag(team.prefix)) || null, instances: [], work: [], unreadable: [], paused: false, missing: [], inFlight: false, go: false };
  if (!team || !Array.isArray(team.roles)) { out.unreadable.push('team.json (no team manifest found)'); return out; }
  const roster = f.roster || {};
  // the host manager's session is its own systemd unit's (host-manager.js install, Restart=always): a
  // second server started here beside it would be a second link in one directory
  const mine = M.expandInstances(team).filter((i) => !(i.role && i.role.retired) && i.role.host === f.host && M.canonicalRoleId(i.role.id) !== 'host-manager' && (!f.one || i.instance === f.one));
  // the work in flight, product-wide: any one of them means the team must be up
  if (f.inProgress && f.inProgress.unreadable) out.unreadable.push(`beads in progress (${f.inProgress.unreadable})`);
  else if ((f.inProgress || []).length) out.work.push(`${f.inProgress.length} bead${f.inProgress.length === 1 ? '' : 's'} in progress (${f.inProgress.slice(0, 3).map((b) => b.id).join(', ')}${f.inProgress.length > 3 ? ', ...' : ''})`);
  if (f.prs && f.prs.unreadable) out.unreadable.push(`open pull requests (${f.prs.unreadable})`);
  else for (const p of (f.prs || []).filter((x) => /^team\//.test(String(x.headRefName || '')))) out.work.push(`pull request #${p.number} open from ${p.headRefName}`);
  for (const m of f.messages || []) out.work.push(`${m.entries.length} message${m.entries.length === 1 ? '' : 's'} waiting for ${m.to}`);
  for (const h of f.handoffs || []) out.work.push(`a ${h.step} handoff of ${h.bead} waiting for ${h.to}`);
  if (f.paused && f.paused.unreadable) out.unreadable.push(`the owner's pause (${f.paused.unreadable})`);
  else out.paused = Boolean(f.paused);
  if (f.live === null) out.unreadable.push('the open sessions (`claude agents --json` failed), so which role sessions run is not known');
  const t = ms(f.now);
  const rows = f.rows || [];
  for (const { instance, role } of mine) {
    const e = roster[instance] || {};
    const roleDir = e.role_dir || f.defaultDir(instance);
    const same = (d) => Boolean(d) && path.resolve(d) === path.resolve(roleDir);
    const it = { instance, roleDir, name: SN.sessionName(instance, team.prefix), running: null, remoteId: null, skip: null, held: null };
    // a role a user unit of its own serves is started and restarted only through that unit
    // unitOf gives a name (a test's) or unitServing's { unit, written, hand, own }
    const served = f.unitOf ? f.unitOf(roleDir) : null;
    const unit = served ? (typeof served === 'string' ? served : served.unit) : null;
    const own = Boolean(served && typeof served === 'object' && served.written);
    if (unit) it.unit = unit;
    // every live session of this instance (lib/one-session.js): in or under its role directory, or under
    // its own session name; the roster's own session first when it is one of them
    const lives = OS.liveOf(instance, { roleDir, live: f.live, prefix: team.prefix }) || [];
    const open = lives.find((s) => e.session_id && s.sessionId === e.session_id) || lives[0] || null;
    if (lives.length > 1) {
      it.twice = OS.described(lives);
      // who the sessions are, apart from their status and their order in the list: what a pair is known by
      it.twiceIds = lives.map((s) => String(s.sessionId || s.pid || s.name || '?')).sort();
    }
    // a restart onto the installed plugin is a start too: the same caps hold both, but for one that moved the session
    // onto a new version (moves)
    // and so is a restart whose server stopped but whose new one did not start (the session went down)
    const starts = rows.filter((r) => (r.type === 'start' || r.type === 'restart' || (r.type === 'restart-failed' && r.stopped)) && r.instance === instance);
    const last = starts[starts.length - 1] || null;
    // a start whose process exited within SETTLE_MS of it (a 'failed' row names it) is a failed start, not
    // a start that holds the next one for an hour: it is retried at the next pass, within the daily cap
    const failed = last ? rows.find((r) => r.type === 'failed' && r.instance === instance && r.start_at === last.at) || null : null;
    // alive(pid) is true, false, or null when the process list could not be read: unknown is neither
    // running (the instance is named, not hidden in "all running") nor a start (it may be a second link)
    const alive = open || !last || failed ? false : f.alive(last.pid);
    if (open) {
      it.running = `session ${open.name || open.sessionId || 'open'} in ${roleDir}`;
      it.stale = staleOf(f, { e, open, roleDir, starts, last, t, team, name: it.name, instance, same, forced: Array.isArray(f.force) && f.force.includes(instance), unit, served, role: role && role.id });
      // a restart stops one session and starts another: with two running it would still leave two
      if (it.stale && it.twice && !it.stale.skip) it.stale.skip = `it runs twice (${it.twice}); one must end first`;
    }
    // the server this started last still runs: its session may not be listed yet, and a second server
    // in one directory would be a second link
    else if (alive === true) it.running = `its Remote Control server started ${WD.clock(ms(last.at))} (pid ${last.pid}) still runs`;
    else if (f.live === null) it.running = 'not known';
    // the link: the session open there now, else the one claude last recorded for the directory, else the roster's
    const bridge = (f.bridges || []).find((s) => same(s.cwd));
    const pointer = f.pointer(roleDir);
    it.remoteId = (bridge && bridge.bridgeSessionId) || (pointer && pointer.sessionId) || (ID_RE.test(String(e.remote_session_id || '')) ? e.remote_session_id : null);
    if (!it.running) {
      // its last start's session joined (it wrote after the start) and its server is gone:
      // it ran and ended, so it is started again at once, not after the hour that holds a start that died
      const seen = seenBy(f, instance, e);
      const ran = Boolean(last) && seen.at > ms(last.at);
      if (!f.exists(roleDir)) it.skip = `its role directory ${roleDir} is not on this host (prepare-role.js prepares it)`;
      else if (unit && own) it.viaUnit = unit;
      else if (unit && served.own && served.own.length) it.skip = `it is served by the user unit ${unit}, which the delivery plugin did not write, and by the plugin's own ${served.own.join(', ')}: two start paths for one role directory; stop and disable ${unit} (the plugin never changes it), and the plugin's own unit is its start path`;
      else if (unit) it.skip = `it is served by the user unit ${unit}, which is its start path, so no scope is started beside it; the plugin does not start a unit it did not write: start that unit, or replace it with the plugin's own`;
      else { const l = linkFor(it.remoteId, starts, seen, Boolean(failed), t); it.remoteId = l.remoteId; if (l.unsure) it.unsure = true; if (l.staleId) it.staleId = l.staleId; if (l.endedId) it.endedId = l.endedId; }
      const m = modeOf(team);
      if (!it.skip && m.skip) it.skip = m.skip;
      it.mode = m.mode || null;
      const moved = moves(starts, rows);
      const today = starts.filter((r) => !moved.has(r) && t - ms(r.at) < DAY);
      if (failed) it.failed = `its start ${WD.clock(ms(last.at))} (pid ${last.pid}) exited within ${Math.round(SETTLE_MS / 1000)}s`;
      if (!f.pastCap && !it.skip && last && !failed && !ran && t - ms(last.at) < START_EVERY_MS) it.held = `started ${WD.clock(ms(last.at))}; the next start is after ${WD.clock(ms(last.at) + START_EVERY_MS)} (one start an hour)`;
      else if (!f.pastCap && !it.skip && today.length >= DAILY_CAP) it.held = `started ${today.length} times in the last day, the most a day allows; the next start is after ${WD.clock(ms(today[today.length - DAILY_CAP].at) + DAY)}`;
      // the owner's stop by break glass (lib/break-glass.js) holds for its hour, except against his next word on that role
      if (!f.pastCap && !it.skip && f.stoppedUntil && f.stoppedUntil(instance)) it.held = f.stoppedUntil(instance);
      if (!it.skip && alive === null && !failed) it.held = `the process list could not be read, so whether its Remote Control server started ${WD.clock(ms(last.at))} (pid ${last.pid}) still runs is not known`;
      // the plugin's own unit runs run-session, which builds its own command when it starts
      if (!it.viaUnit) it.args = ['remote-control', '--name', it.name, ...(it.remoteId ? ['--session-id', it.remoteId] : STAY_UP), ...(it.mode ? ['--permission-mode', it.mode] : [])];
    }
    out.instances.push(it);
  }
  // The host manager is not one of the instances above: its unit, never a start pass, starts it. But a
  // host manager on an older plugin must still be moved onto the installed one, and its unit is the one
  // way: restarted through that unit (restartStale's unit path, idle on a fresh read, the caps), never
  // stopped and spawned in a scope. Only an older one: a current one is left as it is, even when forced.
  const hostManagers = [];
  for (const { instance } of f.one ? [] : M.expandInstances(team).filter((i) => !(i.role && i.role.retired) && i.role.host === f.host && M.canonicalRoleId(i.role.id) === 'host-manager')) {
    if (!Array.isArray(f.live)) break;
    const e = roster[instance] || {};
    const roleDir = e.role_dir || f.defaultDir(instance);
    const same = (d) => Boolean(d) && path.resolve(d) === path.resolve(roleDir);
    // its sessions: in its role directory, or under its own name <instance>@<host> (host-manager.js run-session)
    const lives = f.live.filter((s) => s && (OS.inside(s.cwd, roleDir) || s.name === `${instance}@${f.host}`));
    const open = lives.find((s) => e.session_id && s.sessionId === e.session_id) || lives[0] || null;
    if (!open) continue;
    const starts = rows.filter((r) => (r.type === 'start' || r.type === 'restart' || (r.type === 'restart-failed' && r.stopped)) && r.instance === instance);
    // the units that serve its directory (unitServing): its own delivery-host-manager.service is the plugin's
    // (it runs run-session), so restarting it is the plugin restarting a unit it wrote; a unit someone else
    // wrote there is named with its fix by staleOf and never restarted
    const sv = f.unitOf ? f.unitOf(roleDir) : null;
    const served = typeof sv === 'string' ? { unit: sv, written: false, hand: [sv], own: [] } : sv;
    const ownUnit = Boolean(served && (served.own || []).includes(HOST_MANAGER_UNIT));
    const st = staleOf(f, { e, open, starts, last: starts[starts.length - 1] || null, t, team, name: `${instance}@${f.host}`, id: instance, roleDir, same, served: served ? { hand: served.hand || [], own: ownUnit ? [HOST_MANAGER_UNIT] : [] } : null, role: 'host-manager' });
    if (!st) continue;
    if (!ownUnit && !(served && (served.hand || []).length)) { st.skip = `its unit ${HOST_MANAGER_UNIT} is not installed on this host for ${roleDir}, and only that unit restarts it (host-manager.js install writes it)`; st.held = null; }
    if (lives.length > 1 && !st.skip) st.skip = `it runs twice (${OS.described(lives)}); one must end first`;
    hostManagers.push({ instance, roleDir, name: `${instance}@${f.host}`, hostManager: true, stale: st });
  }
  if (!mine.length) out.none = `no role of this team runs on host "${f.host}" (team.json names ${[...new Set(team.roles.map((r) => r.host))].join(', ')}); set DELIVERY_HOST to the name team.json gives this host`;
  out.missing = out.instances.filter((i) => !i.running);
  if (f.one) { out.one = f.one; for (const i of out.instances) delete i.stale; } // a start, never a restart
  out.stale = [...out.instances.filter((i) => i.stale), ...hostManagers];
  // a restart needs a full read of the sessions (it checked the session is idle) and a pause that could be
  // read; it does not wait for work in flight: a lane older than the installed plugin is a defect on its own.
  // The owner's pause means no role session is started or woken and no work moves. A session already running,
  // idle between turns, on an older plugin, that the plugin's own unit serves, is still restarted onto the
  // installed plugin through that unit, with every safety and cap of any restart (staleOf, restartStale): that
  // starts no work and wakes nobody, and the owner's rule is one version always, with no owner step. Every other
  // restart waits for the pause to lift: one outside a unit (its server stopped and a new one spawned), and the
  // owner's restart of a session already on the installed plugin. A role not running is still not started.
  out.pauseUnreadable = Boolean(f.paused && f.paused.unreadable);
  if (out.paused) {
    for (const i of out.stale) {
      const st = i.stale;
      if (st.skip || st.held) continue;
      const older = Boolean(st.olderUnrecorded || (st.version && st.installed && PV.compare(st.version, st.installed) === -1));
      // ... once for an installed version: a restart that did not take (the unit found its session live and left
      // it) is not made again while the pause holds. Without this it repeated each hour up to the day's cap, each
      // one a restart of the owner's only channel under his pause (tenth finding of the review of 0.65.24). A
      // restart that failed to be made does not count as that one (staleOf: triedAt).
      if (st.unit && older && st.triedAt) {
        st.pausedHold = true;
        st.held = `a restart onto ${st.installed} was made ${WD.clock(ms(st.triedAt))} and it still runs ${st.version || 'an older version (not recorded)'}; under the owner's pause a version is tried once, so it waits for the pause to lift or for the next version`;
        continue;
      }
      if (st.unit && older) { st.underPause = true; continue; }
      st.pausedHold = true;
      st.held = !st.unit
        ? 'the owner has paused the work; it is not served by the plugin\'s own unit, and a restart outside one stops its Remote Control server and starts a new one, so it waits for the pause to lift'
        : 'the owner has paused the work, and it already runs the installed plugin, so the owner\'s restart waits for the pause to lift';
    }
  }
  out.restart = f.live !== null && !out.pauseUnreadable;
  // Start only on a full read of the sessions: an unknown session list could hide a running session, and
  // a second session in one directory is a second link the owner did not ask for. An unreadable work
  // source only narrows what counts as work: what was read still starts the team.
  out.inFlight = out.work.length > 0;
  out.go = (out.inFlight || Boolean(f.one)) && !out.paused && f.live !== null && !(f.paused && f.paused.unreadable);
  return out;
}

const shown = (bin, args) => `${bin} ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`;

// The plain lines: one per missing instance with the action, an unreadable source said as such, never
// "all running" over a read that failed. started: { instance: { pid, log } } after a start; restarted:
// { instance: { pid, log } | { why } } after a restart pass.
function lines(a, { bin = 'claude', started = null, restarted = null, dryRun = false } = {}) {
  const out = [];
  for (const u of a.unreadable) out.push(`Unreadable: ${u}.`);
  if (a.none) out.push(`Nothing to check here: ${a.none}.`);
  if (a.paused) out.push(`Paused by the owner: no role session is started or woken${(a.stale || []).some((i) => i.stale && i.stale.underPause) ? '; a session already running and idle on an older plugin is restarted onto the installed one through its own unit, which starts no work' : ''}.`);
  if (a.one) out.push(`Only ${a.one}: it was named, so no work in flight is asked for; no other role is started.`);
  else if (a.inFlight) out.push(`Work in flight: ${a.work.join('; ')}.`);
  else out.push(a.unreadable.length ? 'No work in flight in what could be read: no role session is started.' : 'No work in flight (no bead in progress, no open pull request from a team branch, no message or handoff waiting): no role session is started.');
  for (const i of a.missing) {
    const why = `no session in ${i.roleDir}`;
    if (i.skip) { out.push(`Missing: ${i.instance} (${why}); not started: ${i.skip}.`); continue; }
    if (i.held) { out.push(`Missing: ${i.instance} (${why}); held: ${i.held}.`); continue; }
    const how = `${i.failed ? `retry after a failed start (${i.failed}): ` : ''}${shown(bin, i.args || [])} in ${i.roleDir}${i.remoteId ? `, reattaching Remote Control session ${i.remoteId}${i.unsure ? ' (whether its last reattach to it joined is not known, so the link is kept)' : ''}` : ', a new Remote Control session'}${i.staleId ? ` (its reattach to ${i.staleId} never joined)` : ''}${i.endedId ? ` (its reattach to ${i.endedId} ran and ended, as a single-session server does after its task)` : ''}`;
    const s = started && started[i.instance];
    // held at the host's role-session limit by this pass (lib/host-capacity.js): nothing was started
    // or because this pass runs inside a role session's unit with no scope to start it in (lib/role-scope.js)
    if (s && (s.held === 'capacity' || s.held === 'role-unit')) { out.push(`Missing: ${i.instance} (${why}); held: ${s.why}`); continue; }
    if (i.viaUnit) {
      const viaHow = `systemctl --user start ${i.viaUnit}, the plugin's own unit for ${i.roleDir} (it reattaches its recorded session or starts a server that stays up)`;
      if (s && s.failed) out.push(`Failed: ${i.instance} through its user unit ${i.viaUnit}: ${s.why}, so it is not counted as started and is retried at the next pass.`);
      else if (s && s.why) out.push(`Missing: ${i.instance} (${why}); not started: ${s.why}.`);
      else if (s) out.push(`Started: ${i.instance} through its user unit ${i.viaUnit}: ${viaHow}.`);
      else if (a.go) out.push(`Missing: ${i.instance} (${why}); ${dryRun ? 'would start' : 'start runs'}: ${viaHow}.`);
      else out.push(`Missing: ${i.instance} (${why}); not started now (${a.paused ? 'paused' : !a.inFlight && !a.one ? 'no work in flight' : a.pauseUnreadable ? 'the owner\'s pause could not be read' : 'the open sessions could not be read'}); start would run: ${viaHow}.`);
      continue;
    }
    const where = s ? (s.unit ? `, scope ${s.unit}` : s.fallbackFrom ? `, a plain start: systemd-run refused scope ${s.fallbackFrom}` : '') : '';
    if (s && s.fallbackHeld) out.push(`Failed: ${i.instance} (pid ${s.pid}${where}): systemd-run refused the scope, and no plain start followed: ${s.fallbackHeld}; log ${s.log}.`);
    else if (s && s.failed) out.push(`Failed: ${i.instance} (pid ${s.pid}${where}): its process exited within ${Math.round(SETTLE_MS / 1000)}s of the start, so it is not counted as started and is retried at the next pass; ${how}; log ${s.log}.`);
    else if (s) out.push(`Started: ${i.instance} (pid ${s.pid}${where}): ${how}; log ${s.log}.`);
    else if (a.go) out.push(`Missing: ${i.instance} (${why}); ${dryRun ? 'would start' : 'start runs'}: ${how}.`);
    else out.push(`Missing: ${i.instance} (${why}); not started now (${a.paused ? 'paused' : !a.inFlight && !a.one ? 'no work in flight' : a.pauseUnreadable ? 'the owner\'s pause could not be read' : 'the open sessions could not be read'}); start would run: ${how}.`);
  }
  for (const i of a.stale || []) {
    const st = i.stale;
    const older = st.olderUnrecorded || (st.version && st.installed && PV.compare(st.version, st.installed) === -1);
    const what = older || !st.forced ? `${i.instance} runs ${st.olderUnrecorded ? 'an older version of the delivery plugin (not recorded)' : `the delivery plugin ${st.version}`} and ${st.installed} is installed` : `${i.instance}, restart asked by the owner, runs the delivery plugin ${st.version || '(not recorded)'} and ${st.installed || '(not known)'} is installed`;
    const tag = older || !st.forced ? 'Stale' : 'Restart';
    if (st.skip) { out.push(`${tag}: ${what}; not restarted: ${st.skip}.`); continue; }
    if (st.held) { out.push(`${tag}: ${what}; held: ${st.held}.`); continue; }
    const how = st.unit ? `systemctl --user restart ${st.unit}, the user unit that serves ${i.roleDir}` : `stop its Remote Control server (pid ${st.server}), then ${shown(bin, st.args)} in ${i.roleDir}, reattaching Remote Control session ${st.remoteId}`;
    const r = restarted && restarted[i.instance];
    const lost = r && r.cut && r.cut.length ? `; cut off in the background: ${r.cut.join('; ')}` : '';
    if (r && r.unit) out.push(`Restarted: ${i.instance} on ${st.installed}: ${how}${lost}${st.underPause ? ' (under the owner\'s pause: it was running and idle, and the restart starts no work)' : ''}.`);
    else if (r && r.pid) out.push(`Restarted: ${i.instance} on ${st.installed} (pid ${r.pid}): ${how}${lost}; log ${r.log}.`);
    else if (r) out.push(`${tag}: ${what}; not restarted: ${r.why}.`);
    else if (a.restart) out.push(`${tag}: ${what}; ${dryRun ? 'would restart' : 'restart runs'}${st.underPause ? ' under the owner\'s pause (it is running and idle; the restart starts no work)' : ''}: ${how}.`);
    else out.push(`${tag}: ${what}; not restarted now (${a.pauseUnreadable ? 'the owner\'s pause could not be read' : 'the open sessions could not be read'}); restart would ${how}.`);
    if (r && r.unread) out.push(`Not known: whether ${i.instance} had a run going in the background when it was restarted (${r.unread}).`);
  }
  for (const i of a.instances.filter((x) => x.twice)) out.push(`Running twice: ${i.instance}: ${i.twice}. One session per role: Staffing is told (on a start pass) and names the one that stays; nothing more is started for it.`);
  const unknown = a.instances.filter((i) => i.running === 'not known');
  const known = a.instances.filter((i) => i.running && i.running !== 'not known');
  if (unknown.length) out.push(`Not known whether running: ${unknown.map((i) => i.instance).join(', ')}.`);
  if (a.one && known.length) out.push(`Already running: ${known[0].instance}: ${known[0].running}; nothing is started.`);
  else if (a.instances.length && !a.missing.length && !unknown.length && !a.unreadable.length) out.push(`All ${a.instances.length} role sessions of ${a.team || 'this team'} on ${a.host} are running.`);
  else if (known.length) out.push(`Running: ${known.map((i) => i.instance).join(', ')}.`);
  return out;
}

module.exports = { HOST_MANAGER_UNIT, unitFix, unitActivity, servingUnits, unitServing, runsRoleSession, remoteControlUnitFor, unitDirOf, STAY_UP, linkFor, SILENT_FOR_MS, lastSeen, runsHold, LEDGER, ledgerFile, SETTLE_MS, SCOPE_LIMITS, scopedCommand, LOCK, lockFile, LOCK_STALE_MS, startLock, START_EVERY_MS, DAILY_CAP, RC_MODES, hostOf, configDirOf, projectKey, pointerOf, bridgeSessions, remoteSessionOf, ledger, record, modeOf, staleOf, assess, lines, shown };

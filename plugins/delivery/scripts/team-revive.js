#!/usr/bin/env node
// scripts/team-revive.js — the product team's role sessions on this host are running whenever the product
// has work in flight, on the Remote Control links the owner follows (dec-chief-of-staff-000279);
// lib/team-revive.js holds the rules.
//   team-revive.js check [--json] [--project <root>]   read-only: for each role instance of this team on
//                                                      this host, whether a session runs in its role
//                                                      directory, the work in flight, and per missing
//                                                      instance the command start would run. A source that
//                                                      cannot be read is a line that says so.
//   team-revive.js start [--dry-run] [--project <root>] starts each missing instance, detached, in its role
//                                                      directory: `claude remote-control --name <instance>@<team>
//                                                      --spawn same-dir --capacity 1 --permission-mode <team mode>`
//                                                      (a server that stays up after its session completes), or
//                                                      with `--session-id <id>` in place of the spawn flags when a
//                                                      Remote Control session was recorded for it and its last
//                                                      start was not a reattach that ran and ended, each in its
//                                                      own `systemd-run --user --scope` where systemd runs. A start
//                                                      whose process exits within a minute is a failed row,
//                                                      retried at the next pass. Only with
//                                                      work in flight and no owner pause; one start per
//                                                      instance an hour (none for one whose last session ran), six a day; each start is a row in
//                                                      the watchdog's revive.ndjson, its output in its logs.
//   team-revive.js start --only <instance> [--dry-run] [--project <root>]   starts that one role and touches no other:
//                                                      the first start of a role somebody ordered, which has no
//                                                      work yet, so no work in flight is asked for. Every other
//                                                      check holds: the caller, the pause, the caps, the host's
//                                                      session limit, the folder's version, already running. An
//                                                      instance that is unknown, retired or another host's is
//                                                      refused with the reason; exit 1 when it is not running after.
// The host job runs start each pass (watchdog.js run). In a role session only the Chief of Staff and the
// host manager may run start: no other role starts sessions (R-42). --project names any team's root, so
// the host manager checks and starts every team on its machine from its own role directory. Exit codes: 0 ok (a missing session is not an error); 1
// refused; 2 usage.
const fs = require('fs');
const os = require('os');
const path = require('path');
const R = require('./lib/team-revive.js');
const OS = require('./lib/one-session.js');
const WD = require('./lib/watchdog.js');
const { whoAmI } = require('./lib/gate-context.js');

const USAGE = 'usage: team-revive.js check [--json] | team-revive.js start [--dry-run] [--only <instance>]   (each takes --project <root>)';
const CHIEF = 'chief-of-staff';
// the host manager restarts every team on its machine (scripts/host-manager.js), so it starts sessions too
const STARTERS = [CHIEF, 'host-manager'];

function parse(argv) {
  const o = { _: [], json: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--project' || a === '--only') { if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`${a} needs a value`); o[a.slice(2)] = argv[++i]; }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else o._.push(a);
  }
  return o;
}

// A Remote Control server alive at pid: a pid the system gave to another program since is not ours.
// true, false, or null when ps fails (throws, exits non-zero, times out): the process list could not be
// read, which is neither running nor gone (lib/team-revive.js assess names it and starts nothing).
const psCommand = (pid) => require('child_process').execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
function serverAlive(pid, { exec = psCommand, kill = (p) => process.kill(p, 0) } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { kill(pid); } catch (err) { if (err.code !== 'EPERM') return false; }
  let cmd;
  try { cmd = String(exec(pid)); } catch (err) { return null; }
  return !cmd.trim() || /remote-control/.test(cmd);
}

// The Remote Control server a session process runs under: its parent, when that parent's command is
// `claude remote-control` (claude 2.1.318 runs each Remote Control session as a child `--print --sdk-url`
// process of the server, read on a real host). { pid, self } with self when this very process runs
// inside it (stopping it would stop this pass), null when the parent is no Remote Control server, or
// { unreadable } when ps fails.
const psRow = (pid) => require('child_process').execFileSync('ps', ['-o', 'ppid=,command=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
function parentOf(pid, exec) {
  const m = String(exec(pid)).trim().match(/^(\d+)\s+([\s\S]*)$/);
  return m ? { ppid: Number(m[1]), command: m[2] } : null;
}
const RC_SERVER = /(^|[\s/])claude(\s|$)[\s\S]*\bremote-control\b/;
// every process's pid and command line (ps -eo pid=,args=): the one read lib/host-capacity.js counts role
// servers from
const psAll = () => require('child_process').execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, maxBuffer: 16 * 1024 * 1024 });
function serverOf(pid, { exec = psRow, self = process.pid } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    const p = parentOf(pid, exec);
    if (!p || p.ppid <= 1) return null;
    const server = parentOf(p.ppid, exec);
    if (!server || !RC_SERVER.test(server.command)) return null;
    // this process inside the server's tree: walk up from here, a bounded number of steps
    let inside = false;
    let q = self;
    for (let n = 0; n < 32 && q > 1; n++) {
      if (q === p.ppid) { inside = true; break; }
      const r = parentOf(q, exec);
      if (!r) break;
      q = r.ppid;
    }
    return { pid: p.ppid, self: inside };
  } catch (err) { return { unreadable: String(err.message || err).split('\n')[0].slice(0, 120) }; }
}

// Stop a Remote Control server and wait for it and its session to be gone: true when both are, false
// after waitMs (a server that did not stop is never doubled by a second one in its directory).
const sleep = (msec) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, msec);
// The start of a role's own unit, one the plugin wrote (lib/team-revive.js servingUnits, written): a unit
// its start limit failed is reset first, which only the plugin's own unit ever is. A unit someone else
// wrote is never started, reset or changed here.
const unitCommand = (c, a) => require('child_process').execFileSync(c, a, { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
function startOwnUnit(unit, { exec = unitCommand } = {}) {
  try { exec('systemctl', ['--user', 'reset-failed', unit]); } catch (err) { /* not failed: nothing to reset */ }
  exec('systemctl', ['--user', 'start', unit]);
}

// The unit start and restart a start pass is handed (the watchdog's, an upgrade's, the owner's restart), each made only
// after the unit's entry in the service directory is read (lib/service-directory.js beforeChange,
// dec-chief-of-staff-000485): a refusal throws with its reason, which the pass records and says. A
// restart is of a running unit; a start is of a missing role's unit, which is down, so it goes ahead with a
// row and a warning while the directory cannot be read. exec: the systemctl runner; sdFetch: the directory's.
function unitOps(root, { exec, sdFetch, now } = {}) {
  const SD = require('./lib/service-directory.js');
  const gate = (unit, action, running) => {
    const g = SD.beforeChange(unit, { action, running, fetch: sdFetch, onUnreachable: SD.unreachableRecorder(root, { now }) });
    if (!g.ok) throw Object.assign(new Error(`not ${action === 'start' ? 'started' : 'restarted'}: ${g.why}`), { refused: true });
  };
  return {
    restartUnit: (unit) => { gate(unit, 'restart', true); exec('systemctl', ['--user', 'restart', unit]); },
    startUnit: (unit) => { gate(unit, 'start', false); startOwnUnit(unit, { exec }); },
  };
}

function stopServer(serverPid, sessionPid, { kill = (p, sig) => process.kill(p, sig), waitMs = 15000, stepMs = 250 } = {}) {
  const gone = (p) => { if (!p) return true; try { kill(p, 0); return false; } catch (err) { return err.code !== 'EPERM'; } };
  try { kill(serverPid, 'SIGTERM'); } catch (err) { if (err.code !== 'ESRCH') return false; }
  for (let waited = 0; waited <= waitMs; waited += stepMs) {
    if (gone(serverPid) && gone(sessionPid)) return true;
    sleep(stepMs);
  }
  return false;
}

// The open pull requests of the product repository, or { unreadable } with why.
function openPrs(team, env, timeout = 20000) {
  const repo = require('./lib/gh-pr.js').productRepoOf(team);
  if (!repo) return { unreadable: 'the product repository is not known: team.json has no product_github' };
  const r = require('child_process').spawnSync('gh', ['pr', 'list', '--repo', repo, '--state', 'open', '--json', 'number,headRefName', '--limit', '200'], { encoding: 'utf8', env, timeout });
  if (r.status !== 0) return { unreadable: `gh pr list --repo ${repo} failed: ${String(r.stderr || r.error || `exit ${r.status}`).trim().split('\n')[0].slice(0, 160)}` };
  let j = null;
  try { j = JSON.parse(r.stdout); } catch (err) { return { unreadable: 'gh pr list gave no JSON' }; }
  return Array.isArray(j) ? j : { unreadable: 'gh pr list gave no list' };
}

// Whether a running session loaded the installed version: its process started after the install that its
// role directory resolves to (a local install for the directory, else the user one) recorded that version.
// The roster's plugin_version is written only when the session runs team-join.js register, so a session
// restarted or resumed on the installed plugin without joining again still records the older one; the
// process start is what a restart actually changes. Unknown (no record, no process time) is false.
function loadedInstalled(config, installed, dir, pid) {
  if (!installed || !pid) return false;
  try {
    const list = (JSON.parse(fs.readFileSync(path.join(config, 'plugins', 'installed_plugins.json'), 'utf8')).plugins || {})['delivery@ai-augmentation-systems'] || [];
    const own = list.find((r) => r.scope === 'local' && dir && r.projectPath === dir) || list.find((r) => r.scope === 'user');
    const out = require('child_process').execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, timeout: 5000 });
    const began = Date.parse(out.trim());
    return Boolean(own && own.version === installed && Number.isFinite(began) && began > Date.parse(own.lastUpdated));
  } catch (err) { return false; }
}

// The facts the rules read, each from its own source; deps replace any of them in a test.
function gather(root, team, { env = process.env, now, bd, live, prs, alive, hostname, home, configDir, pause, installed, server, unitOf, loaded, loadedVersion, one, pastCap } = {}) {
  const config = configDir || R.configDirOf(env, home);
  const bin = env.DELIVERY_CLAUDE_BIN || 'claude';
  const store = bd || require('./lib/bd.js').makeBd({ cwd: root, env: require('./lib/bd.js').bdEnv(root, env), timeoutMs: 15000 });
  let inProgress;
  try { inProgress = store.list({ status: 'in_progress' }) || []; } catch (err) { inProgress = { unreadable: String(err.message || err).split('\n')[0].slice(0, 160) }; }
  let paused;
  try { paused = Boolean((pause || ((r) => require('./lib/goal.js').activePause(r, { warn: false })))(root).paused); } catch (err) { paused = { unreadable: String(err.message || err).split('\n')[0].slice(0, 160) }; }
  const RO = require('./lib/roster.js');
  const TV = require('./lib/team-versions.js');
  const open = live !== undefined ? live : require('./watchdog.js').liveSessions(bin, env);
  let roster = {};
  try { roster = RO.readRoster(root).instances || {}; } catch (err) { roster = {}; }
  return {
    root,
    one,
    // the owner's break glass (lib/break-glass.js): the named role is started past the caps on starts, and nothing else is lifted
    pastCap: Boolean(one && pastCap),
    stoppedUntil: (instance) => require('./lib/break-glass.js').stoppedUntil(root, instance, { env, home, now }),
    now: now || new Date().toISOString(),
    host: R.hostOf(env, hostname !== undefined ? hostname : os.hostname()),
    team,
    roster,
    live: open,
    // when each role's session last wrote, and what a session left going in the background (lib/team-revive.js runsHold)
    seen: R.lastSeen(root, team, { live: open, env, config }),
    runsOf: (dir, s) => {
      const dirs = [dir, s.cwd].filter(Boolean).flatMap((d) => RO.transcriptDirs(d, { ...env, CLAUDE_CONFIG_DIR: config }));
      const file = dirs.map((d) => path.join(d, `${s.sessionId}.jsonl`)).find((x) => fs.existsSync(x));
      // a folder that is there and holds no file of it: it has had no turn yet (lib/roster.js current)
      if (!file && dirs.some((d) => fs.existsSync(d))) return { runs: [] };
      const rows = file ? WD.runRows(file) : null;
      return rows ? { runs: WD.backgroundRuns(rows) } : { unread: file ? 'its transcript could not be read whole' : 'its transcript was not found' };
    },
    installedAt: (dir) => { const i = TV.installs(config); return ((i.entries && TV.folderInstall(i.entries, dir)) || {}).updatedAt || null; },
    // what the folder is prepared with, and since when where that is recorded
    prepared: (dir) => ({ version: TV.preparedWith(dir), at: Date.parse((TV.installHistory(dir).pop() || {}).prepared) }),
    bridges: R.bridgeSessions(config),
    pointer: (dir) => R.pointerOf(config, dir),
    defaultDir: (instance) => path.join(root, '..', `${team && team.project}-team`, instance),
    exists: (dir) => fs.existsSync(dir),
    inProgress,
    prs: prs !== undefined ? (typeof prs === 'function' ? prs(team) : prs) : openPrs(team, env),
    // one kept for a retired role nobody answers for is no work a start could move (lib/inbox.js standIn)
    messages: require('./lib/inbox.js').toActOn(require('./lib/inbox.js').pending(root)).filter((m) => !team || !(require('./lib/inbox.js').standIn(team, m.to) || {}).none),
    handoffs: require('./lib/handoff.js').pending(root),
    paused,
    rows: R.ledger(root),
    alive: alive || serverAlive,
    // the installed plugin: the host job runs it (watchdog.js autoUpgrade)
    installed: installed !== undefined ? installed : require('./lib/plugin-version.js').runningVersion(),
    serverOf: server || serverOf,
    // the version a session loaded, from the folder's install history at its process start (lib/team-versions.js
    // loadedVersion); a test run, or one that injects only `loaded`, keeps the roster's reading (its pids are no processes)
    loadedVersion: loadedVersion !== undefined ? loadedVersion : (loaded || require('./lib/service-directory.js').isTestRun({ ...process.env, ...env })) ? undefined : ((dir, open) => require('./lib/team-versions.js').loadedVersion(config, { loadedInstalled })({ dir }, open, installed !== undefined ? installed : require('./lib/plugin-version.js').runningVersion())),
    // the instance of the session that runs this pass: a unit-served session is never restarted from inside itself
    callerInstance: env.DELIVERY_ROLE || null,
    loadedInstalled: loaded || ((dir, pid) => loadedInstalled(config, installed !== undefined ? installed : require('./lib/plugin-version.js').runningVersion(), dir, pid)),
    // the user unit that serves a role directory (lib/team-revive.js remoteControlUnitFor), under home
    // and whether it is the plugin's own (lib/team-revive.js unitServing)
    unitOf: unitOf || ((dir) => R.unitServing(dir, { home })),
  };
}

// The environment of a started session: no identity of the session that ran this (a Chief of Staff's
// role, actor and Remote Control bridge variables would make the new session answer as it), and the
// role it serves; its role directory's settings set the rest at its start, as for every role session.
const CALLER_VARS = ['DELIVERY_ROLE_ID', 'DELIVERY_ROLE_DIR', 'DELIVERY_PROJECT_ROOT', 'DELIVERY_RUNNER', 'DELIVERY_MODE', 'DELIVERY_LARGE_MODEL', 'DELIVERY_WAKE', 'DELIVERY_WAKE_ID', 'DELIVERY_WAKE_KICK', 'BEADS_ACTOR'];
function startEnv(env, instance) {
  const out = require('./lib/fresh-session-env.js').freshSessionEnv(env, {});
  for (const k of CALLER_VARS) delete out[k];
  for (const k of Object.keys(out)) if (/^CLAUDE_CODE_(BRIDGE_|SESSION_ACCESS_TOKEN|ENVIRONMENT_KIND|WORKER_EPOCH|RESUME_INTERRUPTED_TURN)/.test(k)) delete out[k];
  return { ...out, DELIVERY_ROLE: instance };
}

// Detached, its output in a log: a Remote Control server lives as long as its session, never bounded by
// the wake's two-hour limit (lib/wake-run.js), and outlives the run or the session that started it. It is never the
// child of that session, which waits here a minute (lib/start-apart.js).
function spawnRemote(bin, args, { cwd, env, logPath }) {
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const fd = fs.openSync(logPath, 'a');
  const child = require('./lib/start-apart.js').spawn(bin, args, { cwd, env: require('./lib/fresh-session-env.js').withoutTestRunMark(env), detached: true, stdio: ['ignore', fd, fd] });
  child.on('error', (err) => { try { fs.appendFileSync(logPath, `team-revive: could not start ${bin}: ${err.message}\n`); } catch (e) { /* the log is best effort */ } });
  child.unref();
  fs.closeSync(fd);
  return child.pid || null;
}

// systemd-run, where this user's systemd manager can be reached (lib/role-scope.js)
const systemdRunOf = (...a) => require('./lib/role-scope.js').systemdRunOf(...a);

// systemd-run's own refusal in a start's log, before claude ran: "Failed to start transient scope unit",
// "Failed to connect to bus", "Failed to create bus connection", an unknown property
// systemd-run's own refusal in a start's log (lib/role-scope.js)
const systemdRunRefused = (logFile) => require('./lib/role-scope.js').refusedIn(logFile);

// Whether pid has exited: gone, or a zombie (a detached child of this pass that died is not reaped while
// the pass runs synchronously). A process that cannot be read is taken as still running.
function exited(pid) {
  try { process.kill(pid, 0); } catch (err) { return err.code !== 'EPERM'; }
  try {
    const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return st.slice(st.lastIndexOf(')') + 2, st.lastIndexOf(')') + 3) === 'Z';
  } catch (err) { /* no /proc: macOS */ }
  try { return /^Z/.test(String(require('child_process').execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 })).trim()); } catch (err) { return false; }
}
// The pids among pids that exit within waitMs, polled every stepMs; returns early once all have exited.
function settleStarts(pids, { waitMs = R.SETTLE_MS, stepMs = 2000, isExited = exited, sleep = (t) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, t) } = {}) {
  const gone = new Set(pids.filter((p) => !Number.isInteger(p) || p <= 0));
  for (let waited = 0; ; waited += stepMs) {
    for (const p of pids) if (!gone.has(p) && isExited(p)) gone.add(p);
    if (gone.size === pids.length || waited >= waitMs) return gone;
    sleep(Math.min(stepMs, waitMs - waited));
  }
}

// check, or start: { a, lines, started }. The remote session ids claude recorded are copied into the
// roster on a start pass, so the next start reattaches the owner's link even when claude's own files go.
// A start pass holds the project's start lock (lib/team-revive.js startLock) from its read of the facts to
// its last ledger row, so a second pass (the Chief of Staff's beside the host job's) sees the first's
// starts or starts nothing. check and --dry-run read only and take no lock.
function revive(root, team, opts = {}) {
  if (!opts.start || opts.dryRun) return revivePass(root, team, opts);
  // the guard holds for every caller, a script loading this module included: a start from a role
  // session that may not start sessions is refused here as main() refuses it
  // read twice, the process this runs in and what the caller passes, and refused when either is a role
  // session that may not start sessions: a caller's cwd or env can only make it stricter
  const no = callerRefusal(process.cwd(), process.env) || callerRefusal(opts.cwd || process.cwd(), opts.env || process.env);
  if (no) throw new Error(no);
  const lock = R.startLock(root, opts.clock ? { clock: opts.clock } : {});
  if (lock.held) {
    const { start, dryRun, env = process.env, spawn, force, restartUnit, startUnit, unitSettle, clock, ...deps } = opts;
    const a = { ...R.assess(gather(root, team, { env, ...deps })), go: false, locked: lock.held };
    return { a, started: {}, lines: [`Not started now: another start pass holds the start lock (pid ${lock.held.pid || 'unknown'}, ${path.relative(root, R.lockFile(root))}); it starts what is missing.`] };
  }
  try { return revivePass(root, team, { ...opts, touchLock: () => lock.refresh() }); } finally { lock.release(); }
}

// A stale session is restarted only after a second read of the open sessions finds it still idle (the
// first read may be seconds old), and only once its server stopped; each restart is a ledger row.
// A role a user unit serves (st.unit) is restarted through restartUnit(unit) (systemctl --user restart, the
// caller's), after the same second read: never stopped here, never started in a scope.
// A unit start or restart is settled as a spawned start is (failStarts, hjx.1.6.10.1): unitSettle(unit)
// waits SETTLE_MS and reads whether the unit is up, true, false or null when unknown. A unit that is not up
// by then (its session exited within seconds, as run-session's exit 3 did beside a leftover) gets a
// 'failed' row naming its start: the hourly cap does not hold the next try, and the start still counts
// against the daily cap. unitSettleOf(exec, sleep): the real check, systemctl --user is-active after the
// wait; a caller without unitSettle (a test that injects restartUnit) settles nothing.
function unitSettleOf(exec, sleepFn = sleep) {
  return (unit) => {
    sleepFn(R.SETTLE_MS);
    let state = '';
    try { state = String(exec('systemctl', ['--user', 'is-active', unit]) || ''); } catch (err) { state = String((err && err.stdout) || ''); }
    state = state.trim().split('\n')[0];
    if (state === 'active') return true;
    return /^(inactive|failed|activating|deactivating)$/.test(state) ? false : null;
  };
}
// touchLock: the start lock is refreshed around the wait, so a pass of many settles keeps it
function settleUnit(root, unitSettle, { instance, unit, at, what, touchLock = null }) {
  if (!unitSettle) return null;
  let up = null;
  if (touchLock) touchLock();
  try { up = unitSettle(unit); } catch (err) { up = null; }
  if (touchLock) touchLock();
  if (up !== false) return null;
  const why = `its unit ${unit} was not active ${Math.round(R.SETTLE_MS / 1000)}s after the ${what}`;
  R.record(root, { type: 'failed', at: new Date().toISOString(), instance, start_at: at, unit, via: 'unit', why });
  return why;
}

// A role scope a start made is registered with the owner's service directory (lib/service-directory.js); a
// directory that cannot be reached never holds the start back: the watchdog's next pass registers every
// active role scope it finds. A name the directory lists under another owner is not posted: a ledger row
// says so (directory-held).
function registerScope(root, unit, sdFetch, now) {
  try {
    const SD = require('./lib/service-directory.js');
    const name = SD.scopeName(unit);
    const g = SD.register(name, { fetch: sdFetch });
    if (!g.ok && 'held' in g) R.record(root, { type: 'directory-held', at: now || new Date().toISOString(), unit: name, owner: g.held, why: g.why });
  } catch (err) { /* the next pass registers it */ }
}

// The scope a role's session runs in, as the ledger knows it: the unit of its last start or restart that
// ran, when that was a scope (a row through a user unit, or a plain start, names none).
function lastScope(root, instance) {
  const row = R.ledger(root).filter((x) => x.instance === instance && (x.type === 'start' || x.type === 'restart') && !x.error).pop();
  return row && row.unit && row.via !== 'unit' ? row.unit : null;
}

function restartStale(root, f, a, { env, bin, spawn, stop, relist, systemdRun = null, restartUnit = null, unitSettle = null, touchLock = null, sdFetch: givenFetch, stamp = () => f.now, procs }) {
  const out = {};
  const SD = require('./lib/service-directory.js');
  const sdFetch = SD.passFetch(givenFetch);
  // a wait's bound is kept from its first pass on, so a newer update does not move it on (lib/team-revive.js runsHold)
  const waits = (i, w) => { if (w.first) R.record(root, { type: 'restart-waits', at: f.now, instance: i.instance, session: i.stale.session, until: new Date(w.until).toISOString(), for: w.cut }); };
  for (const i of a.stale) if (i.stale.waits) waits(i, i.stale.waits);
  for (const i of a.stale.filter((x) => !x.stale.skip && !x.stale.held)) {
    const st = i.stale;
    const now = relist();
    if (!Array.isArray(now)) { out[i.instance] = { why: 'the open sessions could not be read again just before the stop' }; continue; }
    const row = now.find((s) => s && s.sessionId === st.session);
    if (!row) { out[i.instance] = { why: 'its session is no longer open; the next pass starts it if it is missing' }; continue; }
    if (row.status !== 'idle') { out[i.instance] = { why: `it became ${row.status || 'busy'} just before the stop` }; continue; }
    // one live session per role (lib/one-session.js): a restart replaces the one it stops, so any other
    // live session of the instance means the new one would be a second
    const others = (OS.liveOf(i.instance, { roleDir: i.roleDir, live: now, prefix: f.team && f.team.prefix }) || []).filter((x) => x.sessionId !== st.session);
    if (others.length) { out[i.instance] = { why: `another session of it is live (${OS.described(others)}); a restart would leave two` }; continue; }
    // what it has going in the background, read again as late as its status; the owner's own restart does not wait
    const bg = R.runsHold(f, { instance: i.instance, roleDir: i.roleDir, open: row, last: f.rows.filter((r) => (r.type === 'start' || r.type === 'restart') && r.instance === i.instance).pop() || null, t: Date.parse(f.now) });
    if (bg.why && !st.forced && !f.asked) { waits(i, bg); out[i.instance] = { why: bg.why }; continue; }
    const lost = bg.cut && bg.cut.length ? { cut: bg.cut } : {};
    const said = { ...lost, ...(bg.unread ? { unread: bg.unread } : {}) };
    // the row's time is when this session has stopped, read as the stop returns, not when the pass began:
    // restarts run one after another with a settle between, and a reply the old session gives before its
    // own stop must not read as a turn since the restart, or it never gets its first-turn wake
    // (lib/watchdog.js, hjx.1.6.12.2). A refused or failed try keeps the time it was tried.
    let at = stamp();
    const forced = st.forced ? { forced: true } : {};
    if (st.unit) {
      if (!restartUnit) { out[i.instance] = { why: `it is served by the user unit ${st.unit}, and this pass has no way to restart a unit` }; continue; }
      try { restartUnit(st.unit); } catch (err) {
        // refused on the service directory's read (unitOps): nothing was restarted, so no cap counts it
        if (err && err.refused) {
          R.record(root, { type: 'restart-refused', at, instance: i.instance, unit: st.unit, from: st.version, to: st.installed, why: err.message, ...forced });
          out[i.instance] = { why: `${st.unit} was ${err.message}` };
          continue;
        }
        const why = String(err.message || err).trim().split('\n')[0].slice(0, 200);
        R.record(root, { type: 'restart-failed', at, instance: i.instance, unit: st.unit, stopped: 'maybe', from: st.version, to: st.installed, error: why, ...lost, ...forced, ...(st.underPause ? { under_pause: true } : {}) });
        // a restart that failed may have stopped the unit's session first: said so, never as nothing changed
        out[i.instance] = { why: `systemctl --user restart ${st.unit} failed: ${why}`, stopped: 'maybe' };
        continue;
      }
      at = stamp();
      R.record(root, { type: 'restart', at, instance: i.instance, unit: st.unit, via: 'unit', session_id: st.remoteId, from_session: st.session, from: st.version, to: st.installed, ...lost, ...forced, ...(st.underPause ? { under_pause: true } : {}) });
      const down = settleUnit(root, unitSettle, { instance: i.instance, unit: st.unit, at, what: 'restart', touchLock });
      out[i.instance] = down ? { why: `${down}; a failed start, retried at the next pass within the daily cap`, failed: true } : { unit: st.unit, ...said };
      continue;
    }
    // with no systemd-run to give the new session a scope it would be a plain child, which is not made from inside a
    // role session's unit (lib/role-scope.js plainStartProblem): said before anything is stopped
    const plainWhy = systemdRun ? null : require('./lib/role-scope.js').plainStartProblem({ procs });
    if (plainWhy) { out[i.instance] = { why: `its session was not restarted: ${plainWhy}` }; continue; }
    // a session outside a user unit is stopped only after the directory is read; refused, nothing was
    // stopped, so no cap counts it
    const scope = lastScope(root, i.instance);
    const g = SD.beforeReplace(scope, { fetch: sdFetch, env });
    if (!g.ok) {
      R.record(root, { type: 'restart-refused', at, instance: i.instance, ...(scope ? { unit: SD.scopeName(scope) } : {}), server: st.server, from: st.version, to: st.installed, why: g.why, ...forced });
      out[i.instance] = { why: `its session was not restarted: ${g.why}` };
      continue;
    }
    if (!stop(st.server, st.pid)) {
      R.record(root, { type: 'restart-failed', at, instance: i.instance, server: st.server, from: st.version, to: st.installed, ...forced });
      out[i.instance] = { why: `its Remote Control server (pid ${st.server}) did not stop` };
      continue;
    }
    at = stamp();
    const logPath = path.join(root, WD.REL, 'logs', `revive-${i.instance}-${at.replace(/[:.]/g, '-')}.log`);
    let pid;
    // a restarted session gets its own scope too, as a start does
    const cmd = require('./lib/role-scope.js').roleCommand(bin, st.args, { instance: i.instance, at, systemdRun });
    try { pid = spawn(cmd.bin, cmd.args, { cwd: i.roleDir, env: startEnv(env, i.instance), logPath }); } catch (err) {
      // its server is already stopped: the row says so, the caps count it, and the next pass starts the missing session
      R.record(root, { type: 'restart-failed', at, instance: i.instance, server: st.server, stopped: st.server, from: st.version, to: st.installed, error: err.message, ...lost, ...forced });
      out[i.instance] = { why: `its Remote Control server stopped, and the new one did not start: ${err.message}`, stopped: true };
      continue;
    }
    R.record(root, { type: 'restart', at, instance: i.instance, pid, args: st.args, ...(cmd.unit ? { unit: cmd.unit } : {}), session_id: st.remoteId, mode: st.mode, from: st.version, to: st.installed, stopped: st.server, log: path.relative(root, logPath), ...lost, ...forced });
    if (cmd.unit) registerScope(root, cmd.unit, sdFetch, at);
    out[i.instance] = { pid, log: path.relative(root, logPath), ...said };
  }
  return out;
}

// A role running twice is told to Staffing (the role that settles which session of an instance stays),
// once per occurrence: the same pair of sessions is not told again at every pass, a new pair is. With no
// Staffing on the team (or a retired one), the Chief of Staff is told. The ending of one session is not this pass's
// (hjx.1.6.17.2). Returns the instances told.
function tellTwice(root, team, a, { now, queue = (r, m) => require('./lib/inbox.js').queue(r, m) } = {}) {
  const rows = R.ledger(root);
  const ids = (team && Array.isArray(team.roles) ? require('./lib/manifest.js').expandInstances(team) : []).filter((i) => !(i.role && i.role.retired)).map((i) => i.instance);
  const to = ids.includes('staffing') ? 'staffing' : 'chief-of-staff';
  const told = [];
  for (const i of a.instances.filter((x) => x.twice)) {
    // the pair is known by its sessions' ids, never by their status or order, which change between
    // passes: a pair whose sessions turn busy or swap places in the list is not told again (rv-198)
    const key = `${i.instance}:${(i.twiceIds || [i.twice]).join(',')}`;
    if (rows.some((r) => r.type === 'twice' && r.key === key)) continue;
    queue(root, { to, from: 'team-revive (host job)', summary: `${i.instance} runs twice`, message: `${i.instance} has two live sessions: ${i.twice}. One session per role: name the one that stays, and the other ends after committing its work (hjx.1.6.17).`, at: now });
    R.record(root, { type: 'twice', at: now, instance: i.instance, key, to });
    told.push(i.instance);
  }
  return told;
}

// only: the instances a start may bring back (the host manager's restart starts the ones that hold
// work and leaves an idle one down); unset, every missing instance
// force: the running instances the owner's restart restarts onto the installed plugin even when they run
// it already (lib/team-revive.js assess), through restartStale and its safeties; unset, only stale ones.
// asked: the owner asked for this pass (host-manager.js restart): no session of it waits for a run it left in the
// background, forced or not; no automatic pass sets it.
// restartUnit(unit): how a role a user unit serves is restarted (the host manager's systemctl)
// replaceOnly: [instance] as restartOnly, for a stale holder the owner confirmed: restarted whatever plugin it runs.
// restartOnly: [instance] the owner confirmed one by one (start.js --migrate --apply): the pass restarts
// those and nothing else: no missing role is started, no other stale session restarted, no roster or
// Staffing note written, so a yes for one session changes only that session.
// A start pass spawns every missing instance, then waits SETTLE_MS (settle) for any that exit at once: those
// get a 'failed' row, are named Failed, and the next pass retries them (lib/team-revive.js assess). settle is
// the real wait only with the real spawn; a test that injects spawn injects settle too, or gets none.
function revivePass(root, team, { start = false, dryRun = false, env = process.env, spawn = spawnRemote, stop = stopServer, relist, settle, systemdRun, only = null, force = null, asked = false, restartOnly: olderOnly = null, replaceOnly = null, restartUnit = null, startUnit = null, unitSettle = null, touchLock = null, clock, heldBack = null, ...deps } = {}) {
  // a restart's time: the clock itself. A caller that fixes the time runs from it, by what its clock has
  // moved since before the reads below, which can take seconds; with no clock its time has stopped
  const tick = clock || Date.now;
  const began = tick();
  // replaceOnly: [instance] a stale holder the owner confirmed (start.js --migrate --apply step 7): as
  // restartOnly, the pass touches that session alone, but whatever plugin it runs; the caller read that it
  // is still a stale holder just before
  const restartOnly = olderOnly || replaceOnly;
  const f = gather(root, team, { env, ...deps });
  if (force) f.force = force;
  f.asked = asked === true;
  const a = R.assess(f);
  // No start from a role folder on a different plugin version than the team's newest, or with none installed (owner
  // rule, 2026-12-21: mixed versions are never allowed): the missing role is held, with the command that fixes it.
  // A version that cannot be read holds it too. The same read serves check and a dry run, so they say it as well.
  const versionProblem = deps.versionProblem || ((dir) => require('./lib/team-versions.js').startProblem(root, dir, { config: deps.configDir || R.configDirOf(env, deps.home) }));
  // A restart asks the same, and also whether the watchdog's last upgrade held the project back (heldBack): a session
  // that runs is left as it is, not brought back in a mode or from a folder that nobody has put right.
  for (const i of [...a.missing, ...(a.stale || []).map((x) => ({ roleDir: x.roleDir, stale: x.stale }))]) {
    const at = i.stale || i;
    if (at.skip || at.held) continue;
    let why;
    try { why = versionProblem(i.roleDir); } catch (err) { why = `its plugin version could not be read (${String((err && err.message) || err).split('\n')[0].slice(0, 120)}), so it is not started`; }
    if (!why && i.stale) why = heldBack;
    if (why) at.held = why;
  }
  // A pause hides nothing: the version problem of a folder is said beside it (the owner's pause holds the start, and
  // the version stays a reason of its own, so it is not found only after the pause is lifted)
  const pausedVersion = [];
  if (a.paused) {
    for (const i of a.instances || []) {
      let why;
      try { why = versionProblem(i.roleDir); } catch (err) { why = `its plugin version could not be read (${String((err && err.message) || err).split('\n')[0].slice(0, 120)})`; }
      if (why) pausedVersion.push(`Version: ${i.instance} (paused as well): ${why}.`);
    }
  }
  const stamp = !deps.now ? () => new Date(tick()).toISOString()
    : clock ? () => new Date(Date.parse(deps.now) + (tick() - began)).toISOString() : () => f.now;
  const bin = env.DELIVERY_CLAUDE_BIN || 'claude';
  const started = {};
  const sdRun = systemdRun !== undefined ? systemdRun : systemdRunOf(env);
  if (start && !dryRun && !restartOnly) {
    const RO = require('./lib/roster.js');
    for (const i of a.instances) if (i.remoteId && f.roster[i.instance] && f.roster[i.instance].remote_session_id !== i.remoteId) { try { RO.setRemoteSession(root, { instance: i.instance, remote_session_id: i.remoteId }); } catch (err) { /* the next pass records it */ } }
  }
  const again = relist || (() => (deps.live !== undefined ? deps.live : require('./watchdog.js').liveSessions(bin, env)));
  if (start && !dryRun && a.go && !restartOnly) {
    // the host's role-session limit (lib/host-capacity.js, team-runtime-26): the role servers this host runs
    // are counted once, each start of this pass adds one, and a start that would pass the limit (or one with
    // no count) is held with the line and a `held: capacity` row
    const HC = require('./lib/host-capacity.js');
    const counted = HC.serversRunning({ ps: deps.ps, cwdOf: deps.cwdOf });
    let added = 0;
    const plainWhy = require('./lib/role-scope.js').plainStartProblem({ procs: deps.procs });
    for (const i of a.missing.filter((x) => !x.skip && !x.held && (!only || only.includes(x.instance)))) {
      const at = f.now;
      // a role whose own server still runs in its directory with no open session is counted against itself:
      // the held line names that server, whose stop frees the place
      const cap = HC.check({ team, running: Number.isInteger(counted.count) ? { count: counted.count + added } : counted, what: i.instance, own: HC.ownServers(counted, { dir: i.roleDir, cwdOf: deps.cwdOf }) });
      if (!cap.ok) {
        R.record(root, { type: 'held', held: 'capacity', at, instance: i.instance, count: cap.count, cap: cap.cap, from: cap.from, why: cap.line });
        started[i.instance] = { why: cap.line, held: 'capacity' };
        continue;
      }
      // with no systemd-run to give it a scope the start is a plain child, which is not made from inside a role
      // session's unit (lib/role-scope.js plainStartProblem); a role its own unit serves is started through that unit
      if (!i.viaUnit && !sdRun && plainWhy) {
        R.record(root, { type: 'held', held: 'role-unit', at, instance: i.instance, why: plainWhy });
        started[i.instance] = { why: `${plainWhy}.`, held: 'role-unit' };
        continue;
      }
      added++;
      // a role the plugin's own unit serves is started through that unit, never in a scope beside it
      if (i.viaUnit) {
        // with no start the caller made (team-revive.js start, or any pass that gave none), the start still
        // reads the unit's service-directory entry first (unitOps): no path starts a plugin unit unread
        try { (startUnit || unitOps(root, { exec: deps.unitExec || unitCommand, sdFetch: deps.sdFetch, now: at }).startUnit)(i.viaUnit); } catch (err) {
          // refused on the service directory's read (unitOps): no start was made, so no cap counts it
          if (err && err.refused) {
            R.record(root, { type: 'start-refused', at, instance: i.instance, unit: i.viaUnit, why: err.message });
            started[i.instance] = { why: `${i.viaUnit} was ${err.message}`, unitStart: true };
            continue;
          }
          const why = String((err && (err.stderr || err.message)) || err).trim().split('\n')[0].slice(0, 200);
          // a start row all the same, with its error: the hourly and daily caps hold for a unit that keeps failing
          R.record(root, { type: 'start', at, instance: i.instance, unit: i.viaUnit, via: 'unit', error: why });
          started[i.instance] = { why: `the start of its user unit ${i.viaUnit} failed: ${why}`, unitStart: true };
          continue;
        }
        R.record(root, { type: 'start', at, instance: i.instance, unit: i.viaUnit, via: 'unit' });
        started[i.instance] = { unit: i.viaUnit, unitStart: true, at };
        // a unit whose session exited within seconds is a failed start, retried at the next pass
        const down = settleUnit(root, unitSettle, { instance: i.instance, unit: i.viaUnit, at, what: 'start', touchLock });
        if (down) started[i.instance] = { ...started[i.instance], failed: true, why: down };
        continue;
      }
      const logPath = path.join(root, WD.REL, 'logs', `revive-${i.instance}-${at.replace(/[:.]/g, '-')}.log`);
      const cmd = require('./lib/role-scope.js').roleCommand(bin, i.args, { instance: i.instance, at, systemdRun: sdRun });
      const pid = spawn(cmd.bin, cmd.args, { cwd: i.roleDir, env: startEnv(env, i.instance), logPath });
      R.record(root, { type: 'start', at, instance: i.instance, pid, args: i.args, session_id: i.remoteId, mode: i.mode, log: path.relative(root, logPath), ...(cmd.unit ? { unit: cmd.unit } : {}) });
      if (cmd.unit) registerScope(root, cmd.unit, deps.sdFetch, at);
      started[i.instance] = { pid, log: path.relative(root, logPath), at, args: i.args, roleDir: i.roleDir, ...(cmd.unit ? { unit: cmd.unit } : {}) };
    }
    const wait = settle !== undefined ? settle : (spawn === spawnRemote ? settleStarts : null);
    const failStarts = (names) => {
      if (!wait || !names.length) return [];
      if (touchLock) touchLock();
      const gone = wait(names.map((n) => started[n].pid));
      if (touchLock) touchLock();
      const out = names.filter((n) => gone.has(started[n].pid));
      for (const n of out) {
        started[n].failed = true;
        R.record(root, { type: 'failed', at: new Date().toISOString(), instance: n, pid: started[n].pid, start_at: started[n].at, why: `exited within ${Math.round(R.SETTLE_MS / 1000)}s of its start`, log: started[n].log, ...(started[n].unit ? { unit: started[n].unit } : {}) });
      }
      return out;
    };
    // a scoped start whose log shows systemd-run's own refusal (no user manager, a refused property) never
    // reached claude: it is started again at once as a plain detached child, which the next start of the
    // pass waits for in turn, so a host where systemd-run fails still starts its team
    for (const n of failStarts(Object.keys(started).filter((x) => !started[x].unitStart && !started[x].held)).filter((x) => started[x].unit && systemdRunRefused(path.join(root, started[x].log)))) {
      const was = started[n];
      // the plain start is a second start: the sessions are listed again first, and one that is live
      // now (it came up another way meanwhile) is left alone, as a start would leave it
      const nowLive = OS.liveOf(n, { roleDir: was.roleDir, live: again(), prefix: f.team && f.team.prefix });
      if (nowLive === null || nowLive.length) { started[n].fallbackHeld = nowLive === null ? 'the open sessions could not be listed again' : `it is live now (${OS.described(nowLive)})`; continue; }
      // nor from inside a role session's unit, where the plain child would stay
      if (plainWhy) { started[n].fallbackHeld = plainWhy; R.record(root, { type: 'held', held: 'role-unit', at: new Date().toISOString(), instance: n, why: plainWhy, fallback_from: was.unit }); continue; }
      const at = new Date().toISOString();
      const logPath = path.join(root, WD.REL, 'logs', `revive-${n}-${at.replace(/[:.]/g, '-')}.log`);
      const pid = spawn(bin, was.args, { cwd: was.roleDir, env: startEnv(env, n), logPath });
      R.record(root, { type: 'start', at, instance: n, pid, args: was.args, session_id: (a.missing.find((x) => x.instance === n) || {}).remoteId || null, log: path.relative(root, logPath), fallback_from: was.unit });
      started[n] = { pid, log: path.relative(root, logPath), at, args: was.args, roleDir: was.roleDir, fallbackFrom: was.unit };
      failStarts([n]);
    }
  }
  // a role found running twice is told to Staffing on a start pass, never on a check or a dry run, nor by the owner's
  // break glass, which touches the one role it names (the next pass tells it)
  if (start && !dryRun && !restartOnly && !f.pastCap) { try { tellTwice(root, team, a, { now: f.now }); } catch (err) { /* the next pass tells it */ } }
  let restarted = {};
  if (start && !dryRun && a.restart && a.stale.length) {
    // restartOnly is the owner's yes for a session on an older plugin: read again here, under the start lock,
    // one that already runs the installed plugin (another pass restarted it meanwhile) is not restarted, force or not
    const PV = require('./lib/plugin-version.js');
    const older = (st) => Boolean(st.olderUnrecorded || (st.version && st.installed && PV.compare(st.version, st.installed) === -1));
    const current = replaceOnly ? [] : olderOnly ? a.stale.filter((x) => olderOnly.includes(x.instance) && !older(x.stale)) : [];
    const targets = replaceOnly ? { ...a, stale: a.stale.filter((x) => replaceOnly.includes(x.instance)) } : olderOnly ? { ...a, stale: a.stale.filter((x) => olderOnly.includes(x.instance) && older(x.stale)) } : a;
    // a role the plugin's own unit serves is restarted through it, after the unit's service-directory entry is read (unitOps), with no restart the caller made too
    const unitRestart = restartUnit || (targets.stale.some((x) => x.stale && x.stale.unit) ? unitOps(root, { exec: deps.unitExec || unitCommand, sdFetch: deps.sdFetch, now: f.now }).restartUnit : null);
    restarted = restartStale(root, f, targets, { env, bin, spawn, stop, relist: again, systemdRun: sdRun, restartUnit: unitRestart, unitSettle, touchLock, sdFetch: deps.sdFetch, stamp, procs: deps.procs });
    for (const x of current) restarted[x.instance] = { why: !x.stale.version ? 'its plugin version is not recorded, so it is not known to be older; not restarted' : !x.stale.installed ? 'the installed plugin version cannot be read, so it is not known to be older; not restarted' : `it already runs the installed plugin ${x.stale.installed} (${x.stale.version}); not restarted` };
  }
  return { a, started, restarted, lines: [...R.lines(a, { bin, started, restarted, dryRun: start && dryRun }), ...pausedVersion] };
}

// A role session other than the Chief of Staff's or the host manager's never starts sessions; outside any role session (the
// host job, the owner's shell) start runs. The role is read from the marker in or above the directory,
// else from the session's environment, as the watchdog reads it.
// Which session runs the command is read from the processes above it (lib/session-identity.js): the role judged is
// that session's own, whatever DELIVERY_ROLE_ID the command carries; the command's variables and marker are read
// only where no role session is above, where they can only refuse. procs: tests.
function refusal(cwd, env, who, { procs } = {}) {
  const SI = require('./lib/session-identity.js');
  const sid = SI.identify(procs ? { procs } : {});
  const role = require('./watchdog.js').roleContext(cwd, env, { identity: sid, writes: true });
  if (!role) return null;
  // what the command's variables and directory name is judged only where "outside" is established, where it can
  // only refuse; in a sandbox or a session hosted inside a role session's unit nothing they say is read
  // (lib/session-identity.js outside; second review of 0.65.24)
  const id = sid.kind === 'role' ? sid.roleId : SI.outside(sid) ? who.roleId || env.DELIVERY_ROLE_ID || require('./lib/manifest.js').canonicalRoleId(env.DELIVERY_ROLE) || null : null;
  if (STARTERS.includes(id)) return null;
  return `team-revive.js: start is the Chief of Staff's, the host manager's and the host job's (${role}${id ? `, role ${id}` : ''}); run team-revive.js check and tell the Chief of Staff what is missing.`;
}

// The role of the session calling, from its role marker (the instance it names in team.json) or its
// environment, as refusal() reads it, for a caller that gives no who.
function callerRefusal(cwd, env) {
  let who = { roleId: null };
  try {
    const { findRoleMarker, validMarker } = require('../hooks/scripts/role-context.js');
    const v = validMarker(findRoleMarker(cwd));
    if (v) who = { roleId: v.role.id };
  } catch (err) { who = { roleId: null }; }
  return refusal(cwd, env, who);
}

// Why the one role start --only names cannot be started here at all, or null. host: this host's name in team.json.
function namedProblem(team, instance, host) {
  const M = require('./lib/manifest.js');
  const all = team && Array.isArray(team.roles) ? M.expandInstances(team) : null;
  if (!all) return 'its team.json could not be read, so its roles are not known';
  const i = all.find((x) => x.instance === instance);
  if (!i) return `there is no instance "${instance}" in team.json (it names ${all.filter((x) => !x.role.retired).map((x) => x.instance).join(', ')})`;
  if (i.role.retired) return `${instance} is retired in team.json${i.role.served_by ? ` (${i.role.served_by} serves it)` : ''}; team-role.js change ${instance} --retired false makes it active again`;
  if (M.canonicalRoleId(i.role.id) === 'host-manager') return `${instance} is started by its own user unit (host-manager.js install), never here`;
  if (i.role.host !== host) return `${instance} runs on host "${i.role.host}", and this is "${host}"; it is started there`;
  return null;
}

function main(argv, { cwd = process.cwd(), env = process.env, ...deps } = {}) {
  let o;
  try { o = parse(argv); } catch (err) { return { code: 2, out: `team-revive.js: ${err.message}\n${USAGE}` }; }
  const [cmd] = o._;
  if (!['check', 'start'].includes(cmd) || o._.length > 1 || (o.only && cmd !== 'start')) return { code: 2, out: USAGE };
  const { who: given, ...rest } = deps;
  let who;
  // where whoAmI refuses (a session above whose role is not clear), check reads as from outside and start is refused below
  try { who = given || whoAmI({ cwd, env, project: o.project, procs: rest.procs }); } catch (err) { if (err.code !== require('./lib/gate-context.js').IDENTITY_REFUSED) throw err; who = require('./lib/gate-context.js').outsideWho({ cwd, env, project: o.project }); }
  // --project names the team, wherever this runs: in a role directory the marker names the session's own
  // team, and the host manager reads and starts every team on its machine from its own one
  if (!given && o.project && path.resolve(o.project) !== who.root) {
    const root = path.resolve(o.project);
    let team = null;
    try { team = require('./lib/manifest.js').loadManifest(root).team; } catch (err) { team = null; }
    who = { ...who, root, team };
  }
  if (cmd === 'start') { const no = refusal(cwd, env, who, { procs: rest.procs }); if (no) return { code: 1, out: no }; }
  if (!who.root) return { code: 2, out: 'team-revive.js: no project found; pass --project <root>' };
  const one = o.only ? require('./lib/manifest.js').canonicalRoleId(o.only) : undefined;
  if (one) { const no = namedProblem(who.team, one, R.hostOf(env, rest.hostname !== undefined ? rest.hostname : os.hostname())); if (no) return { code: 1, out: `team-revive.js: not started: ${no}.` }; }
  const r = revive(who.root, who.team, { start: cmd === 'start', dryRun: o.dryRun, env, cwd, one, ...rest });
  // one named role: done is that it runs, or was started now
  const s = one && r.started && r.started[one];
  const code = one && !o.dryRun && !(s && !s.why && !s.failed) && !r.a.instances.some((i) => i.running && i.running !== 'not known') ? 1 : 0;
  if (o.json) return { code, out: JSON.stringify({ ...r.a, started: r.started, restarted: r.restarted || {} }, null, 2) };
  return { code, out: r.lines.join('\n') };
}

module.exports = { namedProblem, openPrs, psAll, RC_SERVER, loadedInstalled, spawnRemote, startOwnUnit, unitOps, unitSettleOf, tellTwice, main, revive, gather, startEnv, refusal, callerRefusal, serverAlive, serverOf, stopServer, systemdRunOf, settleStarts, exited, systemdRunRefused };

if (require.main === module) {
  let r;
  // the real processes above this one, whatever a module loaded before this script may have set
  try { r = main(process.argv.slice(2), { procs: require('./lib/session-identity.js').realProcs() }); } catch (err) { r = { code: 2, out: `team-revive.js: ${err.message}\n${USAGE}` }; }
  (r.code ? process.stderr : process.stdout).write(`${r.out}\n`);
  process.exitCode = r.code;
}

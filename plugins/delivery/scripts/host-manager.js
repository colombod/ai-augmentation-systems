#!/usr/bin/env node
// scripts/host-manager.js — the host manager: one role session per machine, opened by the owner from their
// Claude app, that says which role sessions and host jobs of every product team on this machine are down
// and brings them back; lib/host-manager.js holds the rules.
//   host-manager.js status [--json]     per team: how many of its role sessions run, which are down, which
//                                       hold work; per host job unit: running, or stopped since when; a
//                                       source that cannot be read is a SOURCE UNAVAILABLE line, never
//                                       counted as running
//   host-manager.js directory [--json]  read-only: this node's entries in the owner's service directory on
//                                       127.0.0.1:8085 and their health, the delivery plugin's own first
//   host-manager.js restart [--down-only] [--json]    the owner's restart: restarts every installed host job (its timer
//                                       and path units, then one run of its service), running or not, then
//                                       per team starts the missing role sessions that hold work and
//                                       restarts every running one that holds work onto the installed
//                                       plugin (team-revive.js: its caps, its restart of an idle session
//                                       only after a fresh read of the sessions just before any stop; a
//                                       busy one is named, never stopped; a role a user unit serves through
//                                       that unit). It then reads the sessions every 10 s, for up to 5
//                                       minutes, until each session it started or restarted is listed, and
//                                       replies from that read, starting with the installed plugin version:
//                                       Back only for a session listed in its role directory whose roster
//                                       entry records the installed plugin; what did not come back, and why
//   host-manager.js tick                the unattended pass its timer runs every 5 minutes. A silence of 30
//                                       minutes (an instance holding work with no bead note and no wake, a
//                                       host job with no pass) is one outage per team and instance, or team
//                                       and host job, in an outage ledger in the user's state directory; the
//                                       pass that first sees it alerts the owner once. A down instance or a
//                                       silent job is restarted; an instance still listed as running is only
//                                       named in the alert, never stopped: it may be in the middle of a turn
//   host-manager.js install-role [--dry-run] --project <root> [--instance <id>]
//                                       the Chief of Staff's own session unit,
//                                       delivery-role-<instance>-<team tag>.service: run-session in its
//                                       role directory, as the host manager's unit runs (start.js --launch
//                                       --keep-alive runs it). Nothing is installed while a user unit the
//                                       plugin did not write serves that directory: that unit is named,
//                                       never changed
//   host-manager.js install [--dry-run] --project <root> [--instance <id>]
//                                       the systemd user units: delivery-host-manager.service (the Remote
//                                       Control session, restarted always) and the tick's service and timer
//                                       (each watchdog run also runs it when the units are missing and the
//                                       host manager's role directory is prepared)
// The teams are the host file (${XDG_CONFIG_HOME:-~/.config}/delivery/host-teams.json, which each install
// adds its project to) together with every installed watchdog host job. In a role session only the host
// manager runs restart and tick; install runs outside any role session. Exit codes: 0 ok (something down
// is not an error); 1 refused or not installed; 2 usage.
const fs = require('fs');
const os = require('os');
const path = require('path');
const HM = require('./lib/host-manager.js');
const R = require('./lib/team-revive.js');
const M = require('./lib/manifest.js');

const USAGE = 'usage: host-manager.js status [--json] | host-manager.js directory [--json] | host-manager.js restart [--down-only] [--json] | host-manager.js tick | host-manager.js install [--dry-run] --project <root> [--instance <id>] | host-manager.js install-role [--dry-run] --project <root> [--instance <id>] | host-manager.js install-front-door [--dry-run] --project <root> | host-manager.js run-session --project <root> --instance <id>';
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const RESTART_SEC = 30;
// A session that exits at once (an expired sign-in, a refused flag) must not restart every 30 seconds
// for ever. Two bounds, each one a systemd that is too old for the other still has: the delay grows from
// 30 seconds to 30 minutes over 5 restarts (RestartSteps and RestartMaxDelaySec, systemd 254 and later;
// an older one warns of an unknown key and keeps the 30 seconds), and at most 5 starts in 15 minutes
// (StartLimitIntervalSec and StartLimitBurst in [Unit], every systemd in use). A unit that hits the start
// limit is failed until the watchdog's next pass (every 15 minutes) resets it and starts it again.
const RESTART_STEPS = 5;
const RESTART_MAX_DELAY = '30min';
const RESTART_MAX_MS = 32 * 60e3; // that wait, and the start itself
const DEAD_STARTS = 5;
const START_LIMIT_INTERVAL = '15min';
const START_LIMIT_BURST = 5;
// run-session's exit when a host-manager session is already live: a success the unit does not restart
// (SuccessExitStatus and RestartPreventExitStatus). With Restart=always any other exit, 0 included, is
// restarted, so a live host manager made the unit exit five times in its start limit, fail, and be reset
// and started again by the watchdog's next pass, every pass (rv-198). Inactive, the unit is started once a
// pass and stops again until the live session ends.
const ALREADY_RUNNING = 3;
// its own unit, so not inside a watchdog job's cgroup: a Remote Control session and the tools it runs
// need far more tasks than a capped host job allows. KillMode=process on both services: the role
// sessions a restart starts are children of the unit that ran it, and a restart of the host manager (or
// the end of a tick's oneshot run) must not take the team down with it.
const TASKS_MAX = 4096;

function parse(argv) {
  const o = { _: [], json: false, dryRun: false, downOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--down-only') o.downOnly = true;
    else if (a === '--project' || a === '--instance') { if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(`${a} needs a value`); o[a.slice(2)] = argv[++i]; }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else o._.push(a);
  }
  return o;
}

const firstLine = (err) => String((err && (err.stderr || err.message)) || err).trim().split('\n')[0].slice(0, 200);
const runner = (exec) => exec || ((cmd, args) => require('child_process').execFileSync(cmd, args, { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] }));
const whichOf = (has) => has || ((cmd) => { try { require('child_process').execFileSync('which', [cmd], { stdio: 'ignore' }); return true; } catch (err) { return false; } });
const WD = () => require('./watchdog.js');
const jobUnits = (root) => { const tag = WD().tagOf(root); return { timer: `delivery-watchdog-${tag}.timer`, path: `delivery-watchdog-${tag}.path`, service: `delivery-watchdog-${tag}.service` }; };

function readUnit(run, unit) {
  try {
    return HM.unitState(unit, HM.parseShow(run('systemctl', ['--user', 'show', unit, '--no-pager', '-p', 'LoadState', '-p', 'ActiveState', '-p', 'InactiveEnterTimestamp', '-p', 'StateChangeTimestamp'])));
  } catch (err) { return { unit, unavailable: `systemctl --user show failed: ${firstLine(err)}` }; }
}

// The open sessions, read now: `claude agents --json`, or the injected list (a function is a fresh read
// on every call, as a restart's reads after its starts need).
function sessionsNow({ env = process.env, live } = {}) {
  if (typeof live === 'function') return live();
  if (live !== undefined) return live;
  return WD().liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env);
}

// One read of the whole machine. deps: env, home, exec (systemctl), has, live (`claude agents`), teamDeps
// (root -> what team-revive's gather takes in a test: bd, prs, alive, pause, configDir, hostname).
function read({ env = process.env, home = os.homedir(), exec, has, live, teamDeps } = {}) {
  const TR = require('./team-revive.js');
  const unavailable = [];
  const fromFile = HM.readHostTeams(HM.hostFile(env, home));
  if (fromFile.unreadable) unavailable.push(`the host's team list (${fromFile.unreadable})`);
  const roots = HM.teamRoots(fromFile.teams, HM.unitRoots(HM.unitDir(home)));
  const sessions = sessionsNow({ env, live });
  const systemd = whichOf(has)('systemctl');
  const run = runner(exec);
  if (!systemd) unavailable.push('the host job units (no systemctl on this host)');
  const teams = [];
  const units = [];
  for (const root of roots) {
    let team = null;
    try { team = M.loadManifest(root).team; } catch (err) { teams.push({ root, name: path.basename(root), manifestUnavailable: firstLine(err) }); continue; }
    let f;
    let a;
    try { f = TR.gather(root, team, { env, home, live: sessions, ...(teamDeps ? teamDeps(root) : {}) }); a = R.assess(f); } catch (err) { teams.push({ root, name: (team && team.project) || path.basename(root), manifestUnavailable: `its records could not be read: ${firstLine(err)}` }); continue; }
    const t = HM.teamState(root, a, f);
    Object.defineProperty(t, 'facts', { value: f, enumerable: false });
    Object.defineProperty(t, 'team', { value: team, enumerable: false });
    teams.push(t);
    if (!systemd) continue;
    const j = jobUnits(root);
    const timer = { ...readUnit(run, j.timer), job: true, team: t.name, root, service: j.service };
    units.push(timer);
    const p = { ...readUnit(run, j.path), job: true, team: t.name, root };
    if (p.loaded || p.unavailable) units.push(p);
  }
  if (systemd) for (const u of [HM.UNIT, HM.TICK_TIMER]) { const s = readUnit(run, u); if (s.loaded || s.unavailable) units.push(s); }
  return { teams, units, unavailable, live: sessions };
}

function status(deps) {
  const r = read(deps);
  return { read: r, lines: HM.statusLines(r) };
}

// Why a missing instance the restart wanted was not started, from its start pass.
function whyNot(a, i) {
  if (a.locked) return 'another start pass holds the start lock; it starts what is missing';
  if (i.skip) return `not started: ${i.skip}`;
  if (i.held) return `held by the start caps: ${i.held}`;
  if (a.paused) return 'paused by the owner';
  if (!a.inFlight) return 'no work in flight in what could be read';
  if (!a.go) return 'the open sessions could not be read';
  return 'not started';
}

// The restart, from a read already made (the tick's) or a new one.
// restart, tick and install refuse a caller in a role session other than the host manager's, whoever
// calls them: main(), or code that loads this module
// The role a directory's marker names, as team-revive.js reads it: { roleId } or { roleId: null }.
function markerWho(cwd) {
  try { const { findRoleMarker, validMarker } = require('../hooks/scripts/role-context.js'); const v = validMarker(findRoleMarker(cwd)); if (v) return { roleId: v.role.id }; } catch (err) { /* no marker that names a role */ }
  return { roleId: null };
}
// Two readings, and a refusal from either holds: the process this code runs in (its own directory and
// environment), and what the caller passes. A caller's cwd, env or who can only make it stricter: code in
// a builder's session that passes cwd '/' and an empty env, or who host-manager, is still in a builder's
// session.
function guard(cmd, deps) {
  const own = refusal(cmd, process.cwd(), process.env, markerWho(process.cwd()));
  if (own) return own;
  const cwd = deps.cwd || process.cwd();
  return refusal(cmd, cwd, deps.env || process.env, deps.who || markerWho(cwd));
}

// How a restart waits for the sessions it started to be listed: a Remote Control server takes seconds to
// a minute to open its session and record its plugin version. Every read in between is a fresh one.
const POLL_EVERY_MS = 10e3;
const POLL_MAX_MS = 5 * 60e3;
const sleepMs = (msec) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, msec);

// The time of a team's last host job pass: its job log is written by every run (watchdog.js jobFiles)
function lastPassOf(root) { try { return fs.statSync(path.join(root, '.delivery', 'watchdog', 'job.log')).mtimeMs; } catch (err) { return null; } }

// What the silences are read from, per team: its in-progress beads, its watchdog wakes, its last pass.
function factsOf(read, deps = {}) {
  const WDL = require('./lib/watchdog.js');
  const facts = {};
  for (const t of read.teams) {
    if (t.manifestUnavailable) continue;
    const timer = read.units.find((u) => u.root === t.root && u.service);
    facts[t.root] = { inProgress: t.facts.inProgress, wakes: WDL.logRows(t.root).filter((r) => r.type === 'wake'), lastPass: (deps.lastPass || lastPassOf)(t.root), jobInstalled: Boolean(timer && timer.loaded) };
  }
  return facts;
}

// Each started instance's confirmation (lib/host-manager.js confirmation) from a read. old: { root:
// { instance: the session a restart stopped } }, never taken for the one that came back.
function confirmAll(read, want, old = {}) {
  const out = {};
  for (const [root, instances] of Object.entries(want)) {
    const t = read.teams.find((x) => x.root === root);
    out[root] = {};
    for (const i of instances) {
      if (!t || !t.facts) { out[root][i] = { state: 'unread' }; continue; }
      const entry = (t.facts.roster || {})[i] || {};
      out[root][i] = HM.confirmation({ live: t.facts.live, entry, roleDir: entry.role_dir || t.facts.defaultDir(i), installed: t.facts.installed, held: t.facts.held, old: (old[root] || {})[i] || null });
    }
  }
  return out;
}

// The restart, from a read already made (the tick's) or a new one.
// o.facts, o.silent: the tick's, else read here. o.everyTeam (the owner's restart): every installed host
// job is restarted, and every team's start pass runs with force: each running instance holding work,
// restarted by team-revive's stale-session path (its safeties all hold: idle on a fresh read just before
// any stop, its server and recorded link, the caps, a ledger row, one at a time), and a role a user unit
// serves through that unit. The tick runs the start pass only where an instance holding work is down,
// with no force, and restarts no running job.
function restart(deps = {}, before, o = {}) {
  const no = guard('restart', deps);
  if (no) throw new Error(no);
  if (!before) before = read(deps);
  const now = deps.now || new Date().toISOString();
  const facts = o.facts || factsOf(before, deps);
  const silent = o.silent || HM.silences(before, facts, now);
  const TR = require('./team-revive.js');
  const run = runner(deps.exec);
  const plan = HM.restartPlan(before, silent, { everyTeam: Boolean(o.everyTeam) });
  // one window for the whole restart, from here: every team's start pass (and the settle each one waits
  // for a start that exits at once) comes out of it, and so does the wait for what it started
  const sleep = deps.sleep || sleepMs;
  const clock = deps.clock || Date.now;
  const every = deps.pollEveryMs !== undefined ? deps.pollEveryMs : POLL_EVERY_MS;
  const max = deps.pollMaxMs !== undefined ? deps.pollMaxMs : POLL_MAX_MS;
  const t0 = clock();
  const jobErrors = {};
  // the owner's restart: every installed job, running or not; its service runs once only after its timer
  // (and path unit) restarted
  const restartJobErrors = {};
  const ranService = {};
  // each start or restart of a host job's unit (its timer, path unit and service are the plugin's) is made
  // only after the unit's entry in the service directory is read (lib/service-directory.js beforeChange),
  // as every other plugin unit's is: a refused one is named in the reply and the rest goes ahead. One
  // directory for the whole restart: after a request that cannot reach it, the rest do not wait again.
  const SD = require('./lib/service-directory.js');
  const sdf = SD.passFetch(deps.sdFetch);
  const gate = (unit, action, running, root) => SD.beforeChange(unit, { action, running, fetch: sdf, ...(root ? { onUnreachable: SD.unreachableRecorder(root, { now }) } : {}) });
  const rootOf = (unit) => (before.units.find((x) => x.unit === unit) || {}).root || null;
  for (const j of plan.restartJobs.filter((x) => !x.unavailable)) {
    let failed = null;
    for (const u of [j.timer, ...(j.path ? [j.path] : [])]) {
      // a timer or path unit that is down is started by the restart: with the directory unreachable it goes ahead
      const up = Boolean((before.units.find((x) => x.unit === u) || {}).running);
      const g = gate(u, up ? 'restart' : 'start', up, j.root);
      if (!g.ok) { failed = `${u} is not restarted: ${g.why}`; break; }
      try { run('systemctl', ['--user', 'restart', u]); } catch (err) { failed = `restarting ${u} failed (${firstLine(err)})`; break; }
    }
    if (!failed) {
      const g = gate(j.service, 'start', false, j.root);
      if (!g.ok) { failed = `its timer restarted, but ${j.service} is not run: ${g.why}`; ranService[j.service] = `not run: ${g.why}`; }
      else { try { run('systemctl', ['--user', 'start', '--no-block', j.service]); ranService[j.service] = true; } catch (err) { failed = `its timer restarted, but one run of ${j.service} did not start (${firstLine(err)})`; ranService[j.service] = firstLine(err); } }
    }
    if (failed) restartJobErrors[j.timer] = failed;
  }
  const gatedJobs = [];
  for (const unit of plan.jobs) {
    const g = gate(unit, 'start', false, rootOf(unit));
    if (!g.ok) { jobErrors[unit] = `not started: ${g.why}`; continue; }
    gatedJobs.push(unit);
    try { run('systemctl', ['--user', 'start', unit]); } catch (err) { jobErrors[unit] = firstLine(err); }
  }
  // one pass of each restarted job at once, not at its next timer tick; --no-block: a run takes minutes
  for (const u of before.units.filter((x) => x.service && gatedJobs.includes(x.unit))) {
    const g = gate(u.service, 'start', false, u.root);
    if (!g.ok) { jobErrors[u.unit] = jobErrors[u.unit] || `not started: its service ${u.service} is not run: ${g.why}`; continue; }
    try { run('systemctl', ['--user', 'start', '--no-block', u.service]); } catch (err) { jobErrors[u.unit] = jobErrors[u.unit] || `its service did not start: ${firstLine(err)}`; }
  }
  // a job whose timer runs but which has run no pass: one run of its service, once
  const kickErrors = {};
  for (const k of plan.kick) {
    // a service the owner's restart already ran once is not run twice; its outcome is the kick's
    if (ranService[k.service] === true) continue;
    if (ranService[k.service]) { kickErrors[k.service] = ranService[k.service]; continue; }
    if (plan.restartJobs.some((j) => j.service === k.service)) { kickErrors[k.service] = restartJobErrors[k.timer] || 'its timer did not restart'; continue; }
    const g = gate(k.service, 'start', false, k.root);
    if (!g.ok) { kickErrors[k.service] = `not started: ${g.why}`; continue; }
    try { run('systemctl', ['--user', 'start', '--no-block', k.service]); } catch (err) { kickErrors[k.service] = firstLine(err); }
  }
  const refused = {};
  const started = {};
  const restarted = {};
  const held = {};
  const unforced = {};
  const oldSessions = {};
  // a role the plugin's own unit serves is restarted, or started when missing, through that unit, each only
  // after its entry in the service directory is read (team-revive.js unitOps)
  const opsOf = (root) => TR.unitOps(root, { exec: run, sdFetch: sdf, now });
  // each unit start or restart is settled as a spawned start is: down after SETTLE_MS, it is a failed start
  const unitSettle = require('./team-revive.js').unitSettleOf(run, sleep);
  for (const t of before.teams) {
    if (t.manifestUnavailable || !t.team) continue;
    const root = t.root;
    const want = plan.instances[root] || [];
    const force = plan.force[root] || [];
    if (!want.length && !o.everyTeam) continue;
    refused[root] = {};
    let r;
    try {
      r = TR.revive(root, t.team, { start: true, cwd: deps.cwd, env: deps.env || process.env, home: deps.home, live: before.live, relist: () => sessionsNow(deps), only: want, ...(force.length ? { force } : {}), asked: Boolean(o.everyTeam), ...opsOf(root), unitSettle, sdFetch: sdf, ...(deps.spawn ? { spawn: deps.spawn } : {}), ...(deps.stop ? { stop: deps.stop } : {}), ...(deps.teamDeps ? deps.teamDeps(root) : {}) });
    } catch (err) { for (const i of want) refused[root][i] = `the start failed: ${firstLine(err)}`; for (const i of force) (unforced[root] = unforced[root] || {})[i] = `the restart pass failed: ${firstLine(err)}`; continue; }
    started[root] = {};
    // a start that exited within its settle is recorded failed by the start pass: named, not waited for
    for (const [i, x] of Object.entries(r.started || {})) {
      if (x && x.failed) refused[root][i] = 'its start exited at once, recorded failed; the next pass retries it';
      else if (x && x.why) refused[root][i] = x.why;
      else started[root][i] = x;
    }
    for (const i of r.a.missing) if (want.includes(i.instance) && !(r.started || {})[i.instance]) refused[root][i.instance] = whyNot(r.a, i);
    const byStale = Object.fromEntries((r.a.stale || []).map((i) => [i.instance, i.stale]));
    for (const [i, x] of Object.entries(r.restarted || {})) {
      const st = byStale[i] || {};
      (restarted[root] = restarted[root] || {})[i] = { ...x, from: st.version, to: st.installed, ...(st.forced ? { forced: true } : {}) };
      if (x.pid || x.unit) (oldSessions[root] = oldSessions[root] || {})[i] = { sessionId: st.session || null, pid: st.pid || null };
    }
    // a restart not made now (busy, a cap, no server or link, running twice) is named with why
    for (const [i, st] of Object.entries(byStale)) {
      if ((r.restarted || {})[i]) continue;
      if (st.skip) (held[root] = held[root] || {})[i] = { why: st.skip };
      else if (st.held) (held[root] = held[root] || {})[i] = { why: st.held, busy: st.busy || null, held: true };
      else if (!r.a.restart) (held[root] = held[root] || {})[i] = { why: r.a.pauseUnreadable ? 'the owner\'s pause could not be read' : 'the open sessions could not be read', held: true };
    }
    // a running instance the owner asked for that had no restart to make: why
    for (const i of force) {
      if (byStale[i] || (r.restarted || {})[i]) continue;
      const it = r.a.instances.find((x) => x.instance === i);
      (unforced[root] = unforced[root] || {})[i] = r.a.locked ? 'another start pass holds the start lock; it is not restarted now' : it && it.running ? `${it.running}, and no open session of it is listed to restart` : 'whether it runs could not be read';
    }
  }
  // the reply comes from a read made after the restart; while a started session is not listed (or has
  // not recorded its plugin version yet), or a host job whose service it ran has written no new pass,
  // the read is made again, until the window closes
  const startedNames = Object.fromEntries(Object.entries(started).map(([root, x]) => [root, Object.keys(x)]).filter(([, l]) => l.length));
  const restartedNames = Object.fromEntries(Object.entries(oldSessions).map(([root, x]) => [root, Object.keys(x)]));
  const passOf = deps.lastPass || lastPassOf;
  const readPasses = () => Object.fromEntries(plan.kick.map((k) => [k.root, passOf(k.root)]));
  let after = read(deps);
  let confirmed = confirmAll(after, startedNames);
  let restartConfirmed = confirmAll(after, restartedNames, oldSessions);
  let passes = readPasses();
  const newPass = (k) => Number.isFinite(passes[k.root]) && (!Number.isFinite(k.lastPass) || passes[k.root] > k.lastPass);
  const pending = () => [confirmed, restartConfirmed].some((c) => Object.values(c).some((byI) => Object.values(byI).some(HM.waiting))) || plan.kick.some((k) => !kickErrors[k.service] && !newPass(k));
  while (pending() && clock() - t0 < max) {
    sleep(Math.min(every, max - (clock() - t0)));
    after = read(deps);
    confirmed = confirmAll(after, startedNames);
    restartConfirmed = confirmAll(after, restartedNames, oldSessions);
    passes = readPasses();
  }
  const waited = clock() - t0;
  confirmed = { ...confirmAll(after, plan.instances), ...confirmed };
  // the installed plugin, as the teams read it (the reply's first line on the owner's restart)
  const installedOf = (r) => { const t = r.teams.find((x) => x.facts && x.facts.installed); return t ? t.facts.installed : null; };
  const version = o.everyTeam ? (installedOf(after) || installedOf(before) || (() => { try { return require('./lib/plugin-version.js').runningVersion() || null; } catch (err) { return null; } })()) : undefined;
  return { plan, before, after, silent, lines: HM.restartLines(before, after, plan, { refused, jobErrors, started, confirmed, waited, restarted, passes, kickErrors, silent, version, restartJobErrors, held, unforced, restartConfirmed, everyTeam: Boolean(o.everyTeam) }) };
}

// The alert goes to the host manager's own session: a message kept in its team's inbox (lib/inbox.js),
// which that team's watchdog hands to the session as a wake. Returns the instances it was queued for.
function deliverAlert(read, text, env) {
  const out = [];
  for (const t of read.teams) {
    if (t.manifestUnavailable || !t.team) continue;
    const host = t.facts && t.facts.host;
    for (const i of M.expandInstances(t.team).filter((x) => !(x.role && x.role.retired) && M.canonicalRoleId(x.role.id) === HM.ROLE && (!host || x.role.host === host))) {
      try { if (require('./lib/inbox.js').queue(t.root, { to: i.instance, from: 'host-manager tick', summary: 'the team went silent and was restarted', message: text })) out.push(`${t.name} ${i.instance}`); } catch (err) { /* the row below still records the alert */ }
    }
  }
  return out;
}

function tick(deps = {}) {
  const no = guard('tick', deps);
  if (no) throw new Error(no);
  const env = deps.env || process.env;
  const home = deps.home || os.homedir();
  const now = deps.now || new Date().toISOString();
  const before = read(deps);
  const facts = factsOf(before, deps);
  const silent = HM.silences(before, facts, now);
  const file = HM.outageFile(env, home);
  const open = HM.openOutages(HM.readLedger(file));
  const keys = new Set(silent.map((s) => s.key));
  const over = [];
  for (const [key, row] of open) if (!keys.has(key)) { HM.appendRow(file, { type: 'close', key, at: now, outage: row.id }); over.push(row); }
  const overLines = over.map((r) => `the outage open since ${r.at} is over (${r.what})`);
  if (!silent.length) return { code: 0, out: `${now} host manager: nothing silent${overLines.length ? `; ${overLines.join('; ')}` : ''}.`, silent };
  const r = restart(deps, before, { facts, silent });
  const fresh = silent.filter((s) => !open.has(s.key));
  const head = [`${now} host manager: silent: ${silent.map((s) => s.what).join('; ')}.`, ...overLines.map((l) => `Closed: ${l}.`)];
  const still = silent.filter((s) => open.has(s.key)).map((s) => `${s.what} (open since ${open.get(s.key).at}, the owner was alerted then)`);
  if (still.length) head.push(`Still silent, in an open outage: ${still.join('; ')}.`);
  if (!fresh.length) return { code: 0, out: [...head, ...r.lines].join('\n'), silent };
  const t = Date.parse(now) || Date.now();
  const ids = fresh.map((s, k) => HM.appendRow(file, { type: 'open', key: s.key, id: `out-${t}-${k}`, at: now, what: s.what }).id);
  const text = HM.alertText(fresh, r.lines);
  const to = deliverAlert(r.after, text, env);
  HM.appendRow(file, { type: 'alert', at: now, outages: ids, keys: fresh.map((s) => s.key), text, delivered_to: to });
  return { code: 0, out: [...head, ...r.lines, `Alert: ${text}`, to.length ? `Sent to ${to.join(', ')} (its team's inbox; that team's watchdog hands it to the session).` : `No host manager instance is in any team on this host: the alert is in ${file} only.`].join('\n'), silent };
}

// ---- install: the systemd user units ----

// The roles whose session a unit the plugin writes serves: the host manager (one per machine) and each
// team's Chief of Staff (the session the owner talks to). Both run run-session, so both start by the same
// rules: the recorded session reattached once, otherwise a server that stays up.
const UNIT_ROLES = [HM.ROLE, 'chief-of-staff'];
function unitRoleOf(root, team, host, instance) {
  const all = M.expandInstances(team).filter((x) => !(x.role && x.role.retired) && UNIT_ROLES.includes(M.canonicalRoleId(x.role.id)));
  if (instance) return all.find((x) => x.instance === instance) || null;
  return all.find((x) => x.role.host === host && M.canonicalRoleId(x.role.id) === HM.ROLE) || null;
}
// the session name run-session gives a role: the host manager's is per machine (<instance>@<host>), every
// other role's per team, as team-revive names it (<instance>@<team>)
function unitSessionName(team, x, host) {
  return M.canonicalRoleId(x.role.id) === HM.ROLE ? `${x.instance}@${host}` : require('./lib/session-name.js').sessionName(x.instance, team.prefix);
}
// a role's own unit: delivery-role-<instance>-<team tag>, so two teams' Chief of Staff units on one
// machine never share a name, and lib/service-limits.js reads it as a unit that holds one session
const roleUnitName = (root, instance) => `delivery-role-${instance}-${WD().tagOf(root)}.service`;

function hostManagerOf(root, team, host, instance) {
  const all = M.expandInstances(team).filter((x) => !(x.role && x.role.retired) && M.canonicalRoleId(x.role.id) === HM.ROLE);
  if (instance) return all.find((x) => x.instance === instance) || null;
  return all.find((x) => x.role.host === host) || null;
}
// the role directory, as team-revive.js finds it: the roster's, else the team layout's
function roleDirOf(root, team, instance) {
  let e = {};
  try { e = require('./lib/roster.js').readRoster(root).instances[instance] || {}; } catch (err) { e = {}; }
  return { roleDir: e.role_dir || path.join(root, '..', `${team.project}-team`, instance), remote: e.remote_session_id || null };
}

// The Remote Control command the host manager's session runs, read when it starts (run-session), by
// team-revive's own rules (lib/team-revive.js linkFor, STAY_UP): the session last recorded for its role
// directory (claude's own pointer, else the roster's) is reattached once, so a restart of the unit brings
// back the same session in the owner's app; when none is recorded, or the recorded one never joined or
// already ran (a reattach is single-session and ends after its task), a server that stays up after each
// task. Its starts are rows of the team's revive ledger (SESSION_ROW), so the once-only rule holds across
// the unit's restarts. -> { args, roleDir, sessionId, dropped, why, modeSkip }
const SESSION_ROW = 'host-manager-session';
const ROLE_SESSION_ROW = 'role-unit-session';
function sessionArgs(root, team, instance, { env, home, host, name = `${instance}@${host}`, row = SESSION_ROW, now }) {
  const { roleDir, remote } = roleDirOf(root, team, instance);
  const pointer = R.pointerOf(R.configDirOf(env, home), roleDir);
  const recorded = (pointer && pointer.sessionId) || (/^[A-Za-z0-9_-]{1,128}$/.test(String(remote || '')) ? remote : null);
  const starts = R.ledger(root).filter((r) => r.type === row && r.instance === instance);
  const t = Date.parse(now || new Date().toISOString());
  const seen = R.lastSeen(root, team, { env, config: R.configDirOf(env, home) })(instance);
  // where no transcript says whether it joined, a dead link is not tried for ever: DEAD_STARTS starts on it in a row
  // with nothing written, each within the unit's longest wait of the next, going on for longer than an outage does
  let n = 0;
  for (let next = t; n < starts.length; n++) {
    const r = starts[starts.length - 1 - n];
    const at = Date.parse(r.at);
    if (r.session_id !== recorded || seen.at > at || !(next - at >= 0 && next - at <= RESTART_MAX_MS)) break;
    next = at;
  }
  const dead = n >= DEAD_STARTS && t - Date.parse(starts[starts.length - n].at) > R.SILENT_FOR_MS;
  const l = R.linkFor(recorded, starts, seen, dead, t);
  // a unit keeps its session up, the owner's channel among them, so a team.json that newly sets bypassPermissions does
  // not keep it down: until a person applies it, the session starts in the mode its folder was prepared with
  const TV = require('./lib/team-versions.js');
  const m = R.modeOf(TV.bypassHeld(root) ? { ...team, permission_mode: TV.appliedMode(roleDir) || 'auto' } : team);
  const args = ['remote-control', '--name', name, ...(l.remoteId ? ['--session-id', l.remoteId] : R.STAY_UP), ...(m.mode ? ['--permission-mode', m.mode] : [])];
  const dropped = l.staleId || l.endedId || null;
  return { args, roleDir, sessionId: l.remoteId, dropped, why: l.staleId ? (dead ? `never joined in ${n} starts in a row` : 'never joined') : l.endedId ? 'already ran' : null, modeSkip: m.skip || null };
}

function unitFiles(root, team, instance, { env, home, host, roleDir }) {
  const W = WD();
  const dir = HM.unitDir(home);
  const PATH = W.jobPath(env, home);
  const config = env.CLAUDE_CONFIG_DIR || null;
  const m = R.modeOf(team);
  // the directories the ledger and the host file are found by: a unit started by systemd has neither
  // variable unless the unit sets it, so one set at install is carried into the units, and the unit, the
  // owner's shell and the ledger agree on one place
  const xdg = ['XDG_STATE_HOME', 'XDG_CONFIG_HOME'].filter((k) => env[k]).map((k) => `${k}=${env[k]}`);
  const vars = [`PATH=${PATH}`, `DELIVERY_ROLE=${instance}`, `DELIVERY_HOST=${host}`, ...(config ? [`CLAUDE_CONFIG_DIR=${config}`] : []), ...xdg];
  const env1 = vars.map((v) => `Environment=${W.sdq(v)}\n`).join('');
  const launcher = require('./lib/launcher.js').launcherPath(root);
  const log = path.join(HM.stateDir(env, home), 'tick.log');
  return {
    stateDir: HM.stateDir(env, home),
    modeSkip: m.skip || null,
    files: [
      { file: path.join(dir, HM.UNIT), body: `[Unit]\nDescription=delivery host manager: the Remote Control session ${sdName(instance, host)} for every product team on this machine\nAfter=network-online.target\nWants=network-online.target\nStartLimitIntervalSec=${START_LIMIT_INTERVAL}\nStartLimitBurst=${START_LIMIT_BURST}\n\n[Service]\nType=simple\nWorkingDirectory=${W.sdPct(roleDir)}\n${env1}ExecStart=/usr/bin/env ${['node', launcher, 'host-manager.js', 'run-session', '--project', root, '--instance', instance].map(W.sdq).join(' ')}\nKillMode=process\nRestart=always\nSuccessExitStatus=${ALREADY_RUNNING}\nRestartPreventExitStatus=${ALREADY_RUNNING}\nRestartSec=${RESTART_SEC}\nRestartSteps=${RESTART_STEPS}\nRestartMaxDelaySec=${RESTART_MAX_DELAY}\nTasksMax=${TASKS_MAX}\n\n[Install]\nWantedBy=default.target\n` },
      { file: path.join(dir, HM.TICK_SERVICE), body: `[Unit]\nDescription=delivery host manager: the unattended pass over every product team on this machine\n\n[Service]\nType=oneshot\nKillMode=process\nTasksMax=${TASKS_MAX}\nWorkingDirectory=${W.sdPct(root)}\n${vars.filter((v) => !v.startsWith('DELIVERY_ROLE=')).map((v) => `Environment=${W.sdq(v)}\n`).join('')}ExecStart=/usr/bin/env ${['node', launcher, 'host-manager.js', 'tick'].map(W.sdq).join(' ')}\nStandardOutput=append:${W.sdPct(log)}\nStandardError=append:${W.sdPct(log)}\n` },
      { file: path.join(dir, HM.TICK_TIMER), body: `[Unit]\nDescription=delivery host manager: its pass every 5 min\n\n[Timer]\nOnBootSec=2min\nOnUnitActiveSec=5min\n\n[Install]\nWantedBy=timers.target\n` },
    ],
    commands: [['systemctl', ['--user', 'daemon-reload']], ['systemctl', ['--user', 'enable', '--now', HM.UNIT]], ['systemctl', ['--user', 'enable', '--now', HM.TICK_TIMER]]],
  };
}
const sdName = (instance, host) => `${instance}@${host}`.replace(/%/g, '%%');

// Lingering: without it a user unit starts only when the user logs in, not at boot. Reported, never run:
// enabling it is the machine's own setup.
// The account is the one this process runs as (os.userInfo), as watchdog.js lingerLines reads it: never USER or
// LOGNAME, which a command sets, so a line never names another account. Turning it on is watchdog.js install
// --apply's step (it does that for this account itself), so no command is handed to the reader here.
// user (tests): the account name.
function lingerLine(run, env, { user = (() => { try { return os.userInfo().username; } catch (err) { return ''; } })() } = {}) {
  if (!user) return 'Whether lingering is on for this account could not be read (the account name cannot be read): without it the host manager starts at login, not at boot.';
  let out = '';
  try { out = run('loginctl', ['show-user', user, '--property=Linger']); } catch (err) { return `Whether lingering is on for ${user} could not be read (${firstLine(err)}): without it the host manager starts at login, not at boot.`; }
  return /^Linger=yes$/m.test(String(out)) ? null : `Lingering is off for ${user}: the host manager starts at login, not at boot. watchdog.js install --apply turns it on for ${user}, which needs no administrator rights on a standard systemd.`;
}

// The host manager this host would install, by the rules install applies: the team's manifest names a
// host-manager instance on this host (or the one asked for) and its role directory is prepared here.
// -> { team, host, hm, roleDir } or { why, unreadable? } (the line install says). watchdog.js reads it
// before each run's install, so a team with no host manager, or one not yet prepared, is left alone and
// unrecorded; a team.json that cannot be read (missing, not JSON, no roles list) is said, never thrown.
// Prepared means the role directory holds its role marker (.delivery-role.json, which prepare-role.js
// writes): the directory is the roster's role_dir when one is recorded, and role sessions write the
// roster, so a directory that merely exists is not taken as a prepared host manager.
function installTarget(root, o = {}, { env = process.env, hostname } = {}) {
  const unreadable = (err) => ({ unreadable: true, why: `host-manager.js: the team at ${root} could not be read (${firstLine(err)}); nothing was installed.` });
  let team;
  try { team = M.loadManifest(root).team; } catch (err) { return unreadable(err); }
  if (!team || typeof team !== 'object' || !Array.isArray(team.roles)) return unreadable(new Error('team.json has no roles list'));
  const host = R.hostOf(env, hostname !== undefined ? hostname : os.hostname());
  let hm;
  try { hm = hostManagerOf(root, team, host, o.instance); } catch (err) { return unreadable(err); }
  if (!hm) return { why: `host-manager.js: team.json of ${root} has no host manager${o.instance ? ` instance ${o.instance}` : ` on host "${host}"`} (Staffing adds it: team-role.js add host-manager), so its session has no role directory; nothing was installed.` };
  const { roleDir } = roleDirOf(root, team, hm.instance);
  if (!fs.existsSync(roleDir)) return { why: `host-manager.js: the host manager's role directory ${roleDir} is not prepared on this host (prepare-role.js --instance ${hm.instance} prepares it); nothing was installed.` };
  const markerFile = path.join(roleDir, '.delivery-role.json');
  if (!fs.existsSync(markerFile)) return { why: `host-manager.js: the host manager's role directory ${roleDir} is not prepared on this host (it holds no .delivery-role.json; prepare-role.js --instance ${hm.instance} prepares it); nothing was installed.` };
  // the marker must be this instance's: a directory another role was prepared in (or a marker someone
  // wrote by hand with other fields) is not a prepared host manager, so its session is never put there
  let marker = null;
  try { marker = JSON.parse(fs.readFileSync(markerFile, 'utf8')); } catch (err) { marker = null; }
  if (!marker || marker.role !== 'host-manager' || marker.instance !== hm.instance) return { why: `host-manager.js: the role marker in ${roleDir} is not the host manager's (it names role ${(marker && marker.role) || 'none'}, instance ${(marker && marker.instance) || 'none'}; prepare-role.js --instance ${hm.instance} prepares it); nothing was installed.` };
  return { team, host, hm, roleDir };
}

// install(root, o, deps) -> { code, out, wrote }. Used by host-manager.js install, by watchdog.js install
// (when the units are missing), so a team's first install also brings the host manager, and by each
// watchdog run (watchdog.js ensureHostManager) when Staffing prepared the host manager after that.
// wrote: the unit files written, also on a failure part way; attempted: the install got past its guards
// and began writing (a failure from then on is the caller's to record).
// o.onlyMissing (the watchdog's installs): a unit file that already exists is kept as it is, never
// rewritten, so an owner's edit of the tick service or timer survives; the reload, enable and start
// still run, which is how a run repeats an enable that failed without writing anything again.
// deps.writeFile: the write of a unit file (a test's failing write).
// directory [--json]: read-only, this node's entries in the owner's service directory (GET
// /api/services/local) with their health (GET /api/health), the plugin's own first. Exit 1 when the
// directory cannot be read.
function directory({ json = false, sdFetch } = {}) {
  const SD = require('./lib/service-directory.js');
  const l = SD.local({ fetch: sdFetch });
  if (l.unreadable) return { code: 1, out: `host-manager.js: ${l.unreadable}.` };
  const h = SD.health({ fetch: sdFetch });
  const health = h.health || {};
  const rows = l.entries.filter((e) => e && e.name).map((e) => ({ name: e.name, owner: e.owner || null, source: e.source || null, url: e.url || ((e.links || [])[0] || {}).url || null, health: health[e.name] || null, ours: e.owner === SD.OWNER }))
    .sort((a, b) => Number(b.ours) - Number(a.ours) || a.name.localeCompare(b.name));
  if (json) return { code: 0, out: JSON.stringify({ base: SD.BASE, entries: rows, ...(h.unreadable ? { health_unreadable: h.unreadable } : {}) }, null, 2) };
  const lines = [`Service directory ${SD.BASE}: ${rows.length} entr${rows.length === 1 ? 'y' : 'ies'} on this node, ${rows.filter((r) => r.ours).length} the delivery plugin's.`];
  for (const r of rows) lines.push(`${r.ours ? 'Plugin' : 'Other'}: ${r.name}, ${r.health || 'health not known'}${r.owner && !r.ours ? `, owner ${r.owner}` : ''}${r.source ? `, ${r.source}` : ''}${r.url ? `, ${r.url}` : ''}`);
  if (h.unreadable) lines.push(`Health could not be read: ${h.unreadable}.`);
  return { code: 0, out: lines.join('\n') };
}

// The units an install writes, registered with the owner's service directory (dec-chief-of-staff-000485)
// as they are written: lines that say so. The directory's entries are read once first, and a name it lists
// under another owner is never posted (POST upserts: it would become the plugin's), only named. A directory
// that cannot be reached never fails the install; the watchdog's next pass registers what is missing
// (watchdog.js directoryPass).
function registerUnits(units, sdFetch, { env, home } = {}) {
  const SD = require('./lib/service-directory.js');
  const done = [];
  const held = [];
  const removed = [];
  const failed = [];
  const l = SD.local({ fetch: sdFetch });
  for (const n of units) {
    const g = l.unreadable ? { ok: false, why: l.unreadable } : SD.register(n, { fetch: sdFetch, entries: l.entries, env, home });
    if (g.ok) done.push(n); else if ('held' in g) held.push(`${n} (${g.why})`); else if (g.removed) removed.push(n); else failed.push(g.why);
  }
  return [done.length ? `Registered with the service directory: ${done.join(', ')}` : null,
    held.length ? `Not registered with the service directory, held by another owner: ${held.join('; ')}` : null,
    removed.length ? `Not registered with the service directory again, its entry removed since the plugin registered it (the owner may have taken it out of the plugin's hands): ${removed.join(', ')}` : null,
    failed.length ? `Not registered with the service directory: ${[...new Set(failed)].join('; ')}; the watchdog's next pass registers them` : null].filter(Boolean);
}
// Each `enable --now` of an install starts a unit: its directory entry is read first (lib/service-directory.js
// beforeChange). A unit that is down starts even while the directory cannot be read (a row and a warning);
// a refused start is enabled only, and the line says why. -> { commands, lines }
function gateStarts(root, commands, { run, sdFetch, now }) {
  const SD = require('./lib/service-directory.js');
  const lines = [];
  const out = commands.map(([c, a]) => {
    if (c !== 'systemctl' || !a.includes('--now')) return [c, a];
    const unit = a[a.length - 1];
    let st = '';
    try { st = String(run('systemctl', ['--user', 'is-active', unit]) || ''); } catch (err) { st = String((err && err.stdout) || ''); }
    // a unit already active is not started by --now (a start of a running unit does nothing): no change to read for
    if (st.trim().split('\n')[0] === 'active') return [c, a];
    const g = SD.beforeChange(unit, { action: 'start', running: false, fetch: sdFetch, onUnreachable: SD.unreachableRecorder(root, { now }) });
    if (g.ok) return [c, a];
    lines.push(`Not started now: ${g.why}; ${unit} is enabled only.`);
    return [c, a.filter((x) => x !== '--now')];
  });
  return { commands: out, lines };
}

function install(root, o = {}, { env = process.env, home = os.homedir(), exec, has, hostname, cwd, who, writeFile = fs.writeFileSync, live, sdFetch, now, user } = {}) {
  const no = guard('install', { cwd, env, who });
  if (no) return { code: 1, out: no, wrote: [] };
  if (!whichOf(has)('systemctl')) return { code: 1, out: 'host-manager.js: this host has no systemctl, so the host manager\'s units cannot be installed here; nothing was installed.', wrote: [] };
  const target = installTarget(root, o, { env, hostname });
  if (target.why) return { code: 1, out: target.why, wrote: [] };
  const { team, host, hm, roleDir } = target;
  const u = unitFiles(root, team, hm.instance, { env, home, host, roleDir });
  if (u.modeSkip) return { code: 1, out: `host-manager.js: ${u.modeSkip}; nothing was installed.`, wrote: [] };
  const run = runner(exec);
  const file = HM.hostFile(env, home);
  const lines = [];
  const head = `The host manager ${hm.instance}@${host} runs as ${HM.UNIT} in ${roleDir} (Restart=always, started at boot), and ${HM.TICK_TIMER} runs host-manager.js tick every 5 minutes. Teams it serves: ${file}, and every installed watchdog host job.`;
  // the service is started at once only when no host manager is live and the open sessions could be
  // read: started beside a live one it is a second host manager (rv-198). Otherwise it is enabled for the
  // next boot and left to the watchdog's start check (startHostManager), which makes the same match. The
  // dry run prints the same choice.
  const lv = liveHostManager(root, { env, home, hostname, live });
  const startNow = !lv.unreadable && !lv.sessions.length;
  const commands = startNow ? u.commands : u.commands.map(([c, a]) => (a.join(' ') === `--user enable --now ${HM.UNIT}` ? [c, ['--user', 'enable', HM.UNIT]] : [c, a]));
  const notNow = startNow ? null : lv.unreadable ? `the open sessions could not be listed, so ${HM.UNIT} is enabled and left to the watchdog's start check.` : `the host manager already runs, so ${HM.UNIT} is enabled for the next boot.`;
  if (o.dryRun) {
    lines.push(`Dry run. ${head}`, `Would add ${root} to ${file}.`);
    for (const f of u.files) lines.push(`Would write ${f.file}:`, f.body.trimEnd());
    for (const [cmd, args] of commands) lines.push(`Would run: ${cmd} ${args.join(' ')}`);
    if (notNow) lines.push(`Would not start it now: ${notNow}`);
    const l = lingerLine(run, env, user === undefined ? {} : { user });
    if (l) lines.push(l);
    lines.push('Nothing was written.');
    return { code: 0, out: lines.join('\n'), wrote: [] };
  }
  const wrote = [];
  const kept = [];
  try {
    if (HM.addHostTeam(file, root, { say: (l) => lines.push(`Note: ${l}.`) })) lines.push(`Added ${root} to ${file}`);
    const lp = require('./lib/launcher.js').ensureLauncher(root, PLUGIN_ROOT, env.CLAUDE_CONFIG_DIR);
    if (lp) throw new Error(lp);
    for (const f of u.files) {
      if (o.onlyMissing && fs.existsSync(f.file)) { kept.push(f.file); lines.push(`Kept ${f.file} (installed already)`); continue; }
      fs.mkdirSync(path.dirname(f.file), { recursive: true }); writeFile(f.file, f.body); wrote.push(f.file); lines.push(`Wrote ${f.file}`);
    }
    // before the units are enabled: systemd opens the tick's StandardOutput=append: file itself and
    // fails the service (status 209/STDOUT) when its directory is missing
    fs.mkdirSync(u.stateDir, { recursive: true });
    lines.push(...registerUnits(u.files.map((f) => path.basename(f.file)), sdFetch, { env, home }));
    const gated = gateStarts(root, commands, { run, sdFetch, now });
    for (const [cmd, args] of gated.commands) { run(cmd, args); lines.push(`Ran: ${cmd} ${args.join(' ')}`); }
    lines.push(...gated.lines);
    if (notNow) lines.push(`Not started now: ${notNow}`);
  } catch (err) { return { code: 1, out: `${lines.join('\n')}\nhost-manager.js: not installed (${firstLine(err)})`.trim(), wrote, kept, attempted: true }; }
  lines.push(`Installed. ${head}`);
  const l = lingerLine(run, env, user === undefined ? {} : { user });
  if (l) lines.push(l);
  return { code: 0, out: lines.join('\n'), wrote, kept, attempted: true };
}

// The front door (lib/front-door.js, team-runtime-28): this host's one Remote Control server that belongs to
// no role and takes new sessions from the Claude app, each in its own worktree. It writes only its own unit
// and directory; a listener unit someone else wrote is named and left as it is. The owner's typed yes is
// asked by start.js --migrate --apply, which runs this; the dry run prints the unit and the undo and writes
// nothing. -> { code, out, wrote }
const frontDoorPlan = (o) => require('./lib/front-door.js').plan(o);
function installFrontDoor(root, o = {}, { env = process.env, home = os.homedir(), exec, has, hostname, cwd, who, writeFile = fs.writeFileSync, sdFetch, now, git } = {}) {
  // on the owner's record (o.ownerRecord, verified and scoped by start.js --migrate --apply --owner-record)
  // the host manager's own session may install it: the owner said yes from a phone, with no terminal
  const no = o.dryRun ? null : guard(o.ownerRecord ? 'install-front-door-on-record' : 'install-front-door', { cwd, env, who });
  if (no) return { code: 1, out: no, wrote: [] };
  if (!whichOf(has)('systemctl')) return { code: 1, out: 'host-manager.js: this host has no systemctl, so the front door\'s unit cannot be installed here; nothing was installed.', wrote: [] };
  const p = frontDoorPlan({ env, home, hostname });
  const { FD, s, body } = p;
  const commands = [['systemctl', ['--user', 'daemon-reload']], ['systemctl', ['--user', 'enable', '--now', s.unit]]];
  const head = `The front door of ${s.host} runs as ${s.unit}: ${p.command}, in ${s.dir} (a git repository of its own, outside every role directory; Restart=always, started at boot). It belongs to no role and is not counted against budget.role_servers_cap.`;
  const left = p.hand.length ? [`Left alone: ${p.hand.join(', ')} (a listener unit the plugin did not write; it is not edited, stopped or disabled).`] : [];
  const undoLines = ['Undo, in order:', ...p.undo.map((c) => `  ${c}`)];
  if (o.dryRun) {
    const lines = [`Dry run. ${head}`, ...left, `Would make ${s.dir} a git repository with one empty commit (if it is not one).`, `Would write ${s.file}:`, body.trimEnd(), ...commands.map(([c, a]) => `Would run: ${c} ${a.join(' ')}`), ...undoLines, 'Nothing was written.'];
    return { code: 0, out: lines.join('\n'), wrote: [] };
  }
  const run = runner(exec);
  const lines = [...left];
  const wrote = [];
  try {
    if (FD.ensureDir(s.dir, { run: git }).made) lines.push(`Made ${s.dir} (a git repository with one empty commit)`);
    fs.mkdirSync(path.dirname(s.file), { recursive: true }); writeFile(s.file, body); wrote.push(s.file); lines.push(`Wrote ${s.file}`);
    lines.push(...registerUnits([s.unit], sdFetch, { env, home }));
    const gated = gateStarts(root, commands, { run, sdFetch, now });
    for (const [cmd, args] of gated.commands) { run(cmd, args); lines.push(`Ran: ${cmd} ${args.join(' ')}`); }
    lines.push(...gated.lines);
  } catch (err) { return { code: 1, out: `${[...lines, ...undoLines].join('\n')}\nhost-manager.js: the front door was not installed (${firstLine(err)})`.trim(), wrote, attempted: true }; }
  return { code: 0, out: [...lines, `Installed. ${head}`, ...undoLines].join('\n'), wrote, attempted: true };
}

// The Chief of Staff's own unit (installRole): the host manager's session unit, for one team's role. It
// runs run-session, so the session is read when the unit starts (the recorded one reattached once, else a
// server that stays up), its restarts are bounded the same way, KillMode=process keeps what the session
// started through a restart of the unit, and TasksMax is what lib/service-limits.js asks of a unit that
// holds one role session: claude is the unit's own main process (process.execve), so it runs in the
// unit's cgroup and nowhere else.
function roleUnitFiles(root, team, instance, { env, home, host, roleDir }) {
  const W = WD();
  const SL = require('./lib/service-limits.js');
  const unit = roleUnitName(root, instance);
  const config = env.CLAUDE_CONFIG_DIR || null;
  const xdg = ['XDG_STATE_HOME', 'XDG_CONFIG_HOME'].filter((k) => env[k]).map((k) => `${k}=${env[k]}`);
  const vars = [`PATH=${W.jobPath(env, home)}`, `DELIVERY_ROLE=${instance}`, `DELIVERY_HOST=${host}`, ...(config ? [`CLAUDE_CONFIG_DIR=${config}`] : []), ...xdg];
  const launcher = require('./lib/launcher.js').launcherPath(root);
  const name = require('./lib/session-name.js').sessionName(instance, team.prefix).replace(/%/g, '%%');
  const body = `[Unit]\nDescription=delivery role session ${name}: the Remote Control session of ${team.project}'s ${instance}\nAfter=network-online.target\nWants=network-online.target\nStartLimitIntervalSec=${START_LIMIT_INTERVAL}\nStartLimitBurst=${START_LIMIT_BURST}\n\n[Service]\nType=simple\nWorkingDirectory=${W.sdPct(roleDir)}\n${vars.map((v) => `Environment=${W.sdq(v)}\n`).join('')}ExecStart=/usr/bin/env ${['node', launcher, 'host-manager.js', 'run-session', '--project', root, '--instance', instance].map(W.sdq).join(' ')}\nKillMode=process\nRestart=always\nSuccessExitStatus=${ALREADY_RUNNING}\nRestartPreventExitStatus=${ALREADY_RUNNING}\nRestartSec=${RESTART_SEC}\nRestartSteps=${RESTART_STEPS}\nRestartMaxDelaySec=${RESTART_MAX_DELAY}\nTasksMax=${SL.needOf(unit, 0)}\n\n[Install]\nWantedBy=default.target\n`;
  return { unit, file: path.join(HM.unitDir(home), unit), body, modeSkip: R.modeOf(team).skip || null };
}

// The Chief of Staff instance this host would serve with its own unit: the one named, else the team's
// Chief of Staff on this host, with its role directory prepared (its marker names it). -> { team, host, x,
// roleDir } or { why }.
function roleTarget(root, o, { env, hostname }) {
  let team;
  try { team = M.loadManifest(root).team; } catch (err) { return { why: `host-manager.js: the team at ${root} could not be read (${firstLine(err)}); nothing was installed.` }; }
  if (!team || !Array.isArray(team.roles)) return { why: `host-manager.js: the team at ${root} has no roles list; nothing was installed.` };
  const host = R.hostOf(env, hostname !== undefined ? hostname : os.hostname());
  const x = M.expandInstances(team).find((i) => !(i.role && i.role.retired) && M.canonicalRoleId(i.role.id) === 'chief-of-staff' && (o.instance ? i.instance === o.instance : i.role.host === host));
  if (!x) return { why: `host-manager.js: team.json of ${root} has no Chief of Staff${o.instance ? ` instance ${o.instance}` : ` on host "${host}"`}; nothing was installed.` };
  const { roleDir } = roleDirOf(root, team, x.instance);
  let marker = null;
  try { marker = JSON.parse(fs.readFileSync(path.join(roleDir, '.delivery-role.json'), 'utf8')); } catch (err) { marker = null; }
  if (!marker || marker.instance !== x.instance) return { why: `host-manager.js: the role directory ${roleDir} is not prepared for ${x.instance} (no role marker naming it; prepare-role.js --instance ${x.instance} prepares it); nothing was installed.` };
  return { team, host, x, roleDir };
}

// installRole(root, o, deps) -> { code, out, wrote }. Writes the Chief of Staff's own unit, reloads and
// enables it; it is started at once only when no session of it is live (one read of the open sessions):
// started beside a live one it would be a second, and the start pass starts it through this unit once
// that session is gone. A user unit someone else wrote that serves the same directory (a hand-written
// Remote Control service) refuses the install: two start paths would serve one directory. That unit is
// the owner's, so it is named with the fix and never edited, stopped or disabled here.
function installRole(root, o = {}, { env = process.env, home = os.homedir(), exec, has, hostname, cwd, who, live, writeFile = fs.writeFileSync, sdFetch, now, ps, cwdOf, warn = (l) => process.stderr.write(`${l}\n`), user } = {}) {
  const no = guard('install-role', { cwd, env, who });
  if (no) return { code: 1, out: no, wrote: [] };
  if (!whichOf(has)('systemctl')) return { code: 1, out: 'host-manager.js: this host has no systemctl, so the Chief of Staff\'s unit cannot be installed here; nothing was installed.', wrote: [] };
  const t = roleTarget(root, o, { env, hostname });
  if (t.why) return { code: 1, out: t.why, wrote: [] };
  const u = roleUnitFiles(root, t.team, t.x.instance, { env, home, host: t.host, roleDir: t.roleDir });
  if (u.modeSkip) return { code: 1, out: `host-manager.js: ${u.modeSkip}; nothing was installed.`, wrote: [] };
  const hand = R.servingUnits(t.roleDir, { home, exec: runner(exec) }).filter((s) => !s.written && s.unit !== u.unit);
  if (hand.length) return { code: 1, out: hand.map((s) => `host-manager.js: ${s.unit} serves ${t.roleDir} with claude remote-control, and the delivery plugin did not write it, so ${u.unit} is not installed beside it (two start paths would serve one role directory). The plugin never changes that unit: stop and disable ${s.unit} (systemctl --user disable --now ${s.unit}), then run install-role again.`).join('\n'), wrote: [] };
  const run = runner(exec);
  const name = unitSessionName(t.team, t.x, t.host);
  const listed = sessionsNow({ env, live });
  const OS = require('./lib/one-session.js');
  const lives = Array.isArray(listed) ? listed.filter(hostManagerMatch([t.roleDir], [name])) : null;
  // a stale holder (idle, the only open session, not live on the roster) does not hold the start back: the
  // unit starts now and its run-session replaces that session (team-runtime-25), the owner told first
  let roster = null;
  try { const r = require('./lib/roster.js').current(root, { team: t.team, live: listed, env: { ...env, HOME: home } }); roster = r.recovered_from ? null : r.instances; } catch (err) { roster = null; }
  const holder = Array.isArray(lives) && lives.length && roster ? OS.staleHolder(t.x.instance, { sessions: lives, roster, staleMs: OS.staleMsOf(root), now: now ? Date.parse(now) : Date.now() }) : null;
  // a start that adds a server (no session of it open) is counted against the host's role-session limit
  // first (lib/host-capacity.js): over it, or with no count, the unit is enabled and not started now
  let capLine = null;
  if (Array.isArray(lives) && !lives.length) {
    const HC = require('./lib/host-capacity.js');
    const running = HC.serversRunning({ ps, cwdOf });
    const cap = HC.check({ team: t.team, running, what: t.x.instance, own: HC.ownServers(running, { dir: t.roleDir, cwdOf }) });
    if (!cap.ok) capLine = cap.line;
  }
  const startNow = Array.isArray(lives) && (!lives.length || Boolean(holder)) && !capLine;
  const commands = [['systemctl', ['--user', 'daemon-reload']], ['systemctl', ['--user', 'enable', ...(startNow ? ['--now'] : []), u.unit]]];
  const replacing = holder ? `${t.x.instance}'s only open session ${OS.described([holder])} is a stale holder (idle, not live on the roster), so ${u.unit} starts now and its run-session replaces it. ${OS.lostWarning(t.x.instance)}` : null;
  const notNow = startNow ? null : capLine ? `${capLine.replace(/^Not started: /, '')} ${u.unit} is enabled and starts it once the host is under the limit (the start pass starts it through the unit)` : lives ? `${t.x.instance} already runs as ${OS.described(lives)}, so ${u.unit} is enabled and starts it once that session is gone (the start pass starts it through the unit)` : `the open sessions could not be listed, so ${u.unit} is enabled and the start pass starts it`;
  const head = `${t.x.instance} runs as ${u.unit} in ${t.roleDir} (run-session, Restart=always with bounded restarts, started at boot).`;
  if (o.dryRun) {
    const lines = [`Dry run. ${head}`, ...(replacing ? [`Would replace: ${replacing}`] : []), `Would write ${u.file}:`, u.body.trimEnd(), ...commands.map(([c, a]) => `Would run: ${c} ${a.join(' ')}`)];
    if (notNow) lines.push(`Would not start it now: ${notNow}.`);
    lines.push('Nothing was written.');
    return { code: 0, out: lines.join('\n'), wrote: [] };
  }
  // the owner is told what a replace loses before anything starts it, not in the result afterwards
  if (replacing) warn(`host-manager.js: ${replacing}`);
  const lines = [];
  const wrote = [];
  try {
    const lp = require('./lib/launcher.js').ensureLauncher(root, PLUGIN_ROOT, env.CLAUDE_CONFIG_DIR);
    if (lp) throw new Error(lp);
    fs.mkdirSync(path.dirname(u.file), { recursive: true });
    writeFile(u.file, u.body); wrote.push(u.file); lines.push(`Wrote ${u.file}`);
    lines.push(...registerUnits([u.unit], sdFetch, { env, home }));
    const gated = gateStarts(root, commands, { run, sdFetch, now });
    for (const [c, a] of gated.commands) { run(c, a); lines.push(`Ran: ${c} ${a.join(' ')}`); }
    lines.push(...gated.lines);
    if (notNow) lines.push(`Not started now: ${notNow}.`);
  } catch (err) { return { code: 1, out: `${lines.join('\n')}\nhost-manager.js: not installed (${firstLine(err)})`.trim(), wrote }; }
  lines.push(`Installed. ${head}`);
  const l = lingerLine(run, env, user === undefined ? {} : { user });
  if (l) lines.push(l);
  return { code: 0, out: lines.join('\n'), wrote };
}

// run-session: what the host manager's unit runs. The session it reattaches to is read now, not at
// install, and claude replaces this process (process.execve, node 22.15 and later); the project launcher
// the unit's ExecStart goes through replaces itself with this script the same way, so the unit's main
// process is claude and Restart= sees it exit, and a stop of the unit stops claude. A node without execve starts nothing: claude as a child
// would outlive a stop of the unit (KillMode=process stops only the main process), and the next start
// would be a second host manager beside it. deps: execve, resolveBin, now (in a test).
// A live host-manager session: one in its role directory or under its name <instance>@<host>
// (lib/one-session.js), the match run-session makes before it starts one and the watchdog makes before it
// starts the unit (rv-198). { sessions } (possibly none), or { unreadable } when the open sessions could
// not be listed. With no host manager in this project's team.json, the unit's own WorkingDirectory is
// its role directory.
function hostManagerMatch(roleDirs, names) {
  const OS = require('./lib/one-session.js');
  return (s) => Boolean(s) && (roleDirs.some((d) => d && OS.inside(s.cwd, d)) || (Boolean(s.name) && names.includes(s.name)));
}
function liveHostManager(root, { env = process.env, home = os.homedir(), hostname, live } = {}) {
  const host = R.hostOf(env, hostname !== undefined ? hostname : os.hostname());
  let team = null;
  try { team = M.loadManifest(root).team; } catch (err) { team = null; }
  const hm = team ? hostManagerOf(root, team, host) : null;
  const roleDirs = [];
  const names = [];
  if (hm) { roleDirs.push(roleDirOf(root, team, hm.instance).roleDir); names.push(`${hm.instance}@${host}`); }
  try {
    const wd = /^WorkingDirectory=(.+)$/m.exec(fs.readFileSync(path.join(HM.unitDir(home), HM.UNIT), 'utf8'));
    if (wd) roleDirs.push(wd[1].trim().replace(/%%/g, '%'));
  } catch (err) { /* no unit: the team's role directory alone */ }
  if (!roleDirs.length && !names.length) return { sessions: [] };
  const listed = sessionsNow({ env, live });
  if (!Array.isArray(listed)) return { unreadable: true };
  return { sessions: listed.filter(hostManagerMatch(roleDirs, names)) };
}

function resolveOnPath(bin, env) {
  if (bin.includes('/')) return bin;
  for (const d of String(env.PATH || '').split(path.delimiter)) { if (!d) continue; const f = path.join(d, bin); try { fs.accessSync(f, fs.constants.X_OK); return f; } catch (err) { /* not here */ } }
  return null;
}
// A process's cgroup paths, from /proc/<pid>/cgroup (pid 'self': this process), or null when unreadable.
function readCgroup(pid) {
  try { return fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8'); } catch (err) { return null; }
}
// Whether a /proc cgroup text places the process in the host manager's unit (v2 "0::/.../<unit>", or a
// v1 hierarchy line ending in the unit); null when it cannot be read.
function inUnit(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  return text.split('\n').some((l) => { const p = l.split(':').slice(2).join(':').trim(); return p.split('/').includes(HM.UNIT); });
}
// Whether a /proc cgroup text places the process in no service unit at all: every cgroup path holds no
// `.service` segment but the user manager's own `user@<uid>.service` (a `.scope`, a role scope, a login
// session's scope, a slice). A process in any other service is that unit's, possibly one the plugin did
// not write, and the plugin never stops what such a unit runs. null when it cannot be read.
function inNoService(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const paths = text.split('\n').filter((l) => l.trim()).map((l) => l.split(':').slice(2).join(':').trim());
  return paths.every((p) => p.split('/').every((seg) => !/\.service$/.test(seg) || /^user@\d+\.service$/.test(seg)));
}
// The one live host-manager session that runs outside every unit, read while this run is the host
// manager's own unit: { session, server } when its `claude remote-control` server is known and its cgroup
// is in no service (inNoService), and no unit the plugin did not write serves the host manager's
// directory; null for anything else (two sessions, no server, a list or cgroup that cannot be read, this
// run not in the unit, a server in this or any other unit, a hand-written unit on the directory), which
// leaves the live host manager as it is.
// A leftover is the other case replaced: a server in this unit's own cgroup that is not the unit's main
// process. A unit stopped with KillMode=process leaves its processes in its cgroup (a launcher-held unit
// left the host-manager claude there, the unit inactive with MainPID 0), and run-session found it "inside
// the unit" for good. Only a server whose cgroup holds this unit and no other service counts, and only
// when the unit's MainPID is read (systemctl show -p MainPID --value) and is not that server.
function inThisUnitOnly(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const paths = text.split('\n').filter((l) => l.trim()).map((l) => l.split(':').slice(2).join(':').trim());
  return paths.every((p) => { const segs = p.split('/'); return segs.includes(HM.UNIT) && segs.every((seg) => seg === HM.UNIT || !/\.service$/.test(seg) || /^user@\d+\.service$/.test(seg)); });
}
function mainPidOf(run) {
  try {
    const v = String(run('systemctl', ['--user', 'show', HM.UNIT, '-p', 'MainPID', '--value'])).trim();
    return /^\d+$/.test(v) ? Number(v) : null;
  } catch (err) { return null; }
}
function outsideUnit(running, { server, cgroupOf, roleDir, home, unitOf, exec } = {}) {
  if (running.length !== 1 || !running[0].sessionId) return null;
  const s = running[0];
  const srv = (server || require('./team-revive.js').serverOf)(s.pid);
  if (!srv || srv.unreadable || !srv.pid || srv.self) return null;
  const read = cgroupOf || readCgroup;
  if (inUnit(read('self')) !== true) return null;
  const cg = read(srv.pid);
  let leftover = false;
  if (inNoService(cg) !== true) {
    if (inThisUnitOnly(cg) !== true) return null;
    const main = mainPidOf(runner(exec));
    if (main === null || main === srv.pid) return null;
    leftover = true;
  }
  const served = (unitOf || ((d) => R.unitServing(d, { home })))(roleDir);
  if (served && (served.hand || []).length) return null;
  return { session: s, server: srv.pid, leftover };
}
// The services a /proc cgroup text places a process in, other than the user manager's own user@<uid>.service:
// a Set (empty for a scope or a slice alone), or null when it cannot be read.
function servicesIn(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const out = new Set();
  for (const l of text.split('\n').filter((x) => x.trim())) for (const seg of l.split(':').slice(2).join(':').trim().split('/')) if (/\.service$/.test(seg) && !/^user@\d+\.service$/.test(seg)) out.add(seg);
  return out;
}
// run-session beside a stale holder (lib/one-session.js staleHolder): the instance's only open session, idle,
// with no live roster entry (the roster names another session, or its entry is older than the quiet time,
// stall_hours). It is replaced only when, on a fresh second read of the sessions and the roster, it is still
// that; its Remote Control server is known and runs in no unit or in this run's own unit; no unit the
// plugin did not write serves the directory; and this run can start claude in its place. The owner is told
// what is lost before the stop. A busy or live session, or any doubt, keeps exit 3 as before.
// -> null (not a stale holder: the caller's rules apply), { result } (stop here), or { replaced } (go on).
function staleReplace(root, { hm, a, running, match, already, name, row, env, live, now, server, cgroupOf, stop, home, sdFetch, warn, canStart }) {
  const OS = require('./lib/one-session.js');
  const RO = require('./lib/roster.js');
  const nowMs = now ? Date.parse(now) : Date.now();
  const staleMs = OS.staleMsOf(root);
  const rosterNow = (open) => { const r = RO.current(root, { live: open, env: { ...env, HOME: home } }); return r.recovered_from ? null : r.instances; };
  let roster = null;
  try { roster = rosterNow(running); } catch (err) { roster = null; }
  if (!roster) return null;
  const s = OS.staleHolder(hm.instance, { sessions: running, roster, staleMs, now: nowMs });
  if (!s) return null;
  const keep = (why) => ({ result: { code: ALREADY_RUNNING, out: `${already.out} It is a stale holder (idle, not live on the roster for ${Math.round(staleMs / 360000) / 10} h), but it is not replaced: ${why}.` } });
  if (!canStart()) return null;
  const srv = (server || require('./team-revive.js').serverOf)(s.pid);
  if (!srv || srv.unreadable || !srv.pid || srv.self) return keep(srv && srv.unreadable ? `the process list could not be read (${srv.unreadable})` : srv && srv.self ? 'this run is inside it' : 'its Remote Control server is not known');
  const unit = row === SESSION_ROW ? HM.UNIT : roleUnitName(root, hm.instance);
  const read = cgroupOf || readCgroup;
  const own = servicesIn(read('self'));
  if (!own || !own.has(unit)) return keep(`this run is not ${unit}'s own, and only the role's unit replaces it`);
  const theirs = servicesIn(read(srv.pid));
  if (theirs === null) return keep(`the cgroup of its server (pid ${srv.pid}) could not be read`);
  if (theirs.size) return keep(`its server runs in ${[...theirs].join(', ')}, and the plugin never stops what a unit runs`);
  const served = R.unitServing(a.roleDir, { home });
  if (served && (served.hand || []).length) return keep(`${served.hand.join(', ')} serves ${a.roleDir} and the plugin did not write it`);
  const again = sessionsNow({ env, live });
  if (!Array.isArray(again)) return keep('the open sessions could not be listed again just before the stop');
  let rosterAgain = null;
  try { rosterAgain = rosterNow(again); } catch (err) { rosterAgain = null; }
  if (!rosterAgain) return keep('the roster could not be read again just before the stop');
  const still = OS.staleHolder(hm.instance, { sessions: again.filter(match), roster: rosterAgain, staleMs, now: nowMs });
  if (!still || still.sessionId !== s.sessionId) return keep('on a fresh read it is no longer the only open session idle and not live on the roster');
  const sdg = require('./lib/service-directory.js').beforeChange(unit, { action: 'replace', running: true, fetch: sdFetch });
  if (!sdg.ok) return keep(sdg.why);
  warn(`host-manager.js: ${OS.lostWarning(hm.instance)}`);
  if (!(stop || require('./team-revive.js').stopServer)(srv.pid, s.pid)) return { result: { code: 1, out: `host-manager.js: the stale holder ${s.sessionId} of ${hm.instance} was not replaced: its Remote Control server (pid ${srv.pid}) did not stop; no session started.` } };
  R.record(root, { type: 'role-session-replaced', at: now || new Date().toISOString(), instance: hm.instance, server: srv.pid, pid: s.pid || null, session: s.sessionId, why: 'stale holder' });
  return { replaced: `host-manager.js: replaced ${hm.instance}'s stale holder ${s.sessionId} (idle, not live on the roster; Remote Control server pid ${srv.pid} stopped), and ${name} starts in its place.` };
}
// deps (tests): server (team-revive's serverOf), cgroupOf(pid), stop (team-revive's stopServer), exec (systemctl, for the unit's MainPID). warn(line): the lost-messages warning, said before a stale holder's stop.
// The owner's stop (goal.js stop) holds a plugin role unit down across a reboot, a manual start and a restart
// backoff: while the pause holds, or cannot be read (fail closed), run-session starts no session and exits in the
// way the unit does not restart. The host manager's own unit is exempt, and so is the Chief of Staff's unless the
// owner's stop included it (goal.js stop --include-self): the owner's way to say resume must stay reachable, so
// an unreadable pause never holds the host manager or the Chief of Staff, and holds any other role unit.
function heldByStop(root, role, { Goal = require('./lib/goal.js') } = {}) {
  if (role === HM.ROLE) return null;
  try {
    const p = Goal.activePause(root, { warn: false });
    if (!p.paused) return null;
    if (role === 'chief-of-staff') {
      // held only when a stop in force was made with --include-self: any of them, not only the latest
      const g = Goal.read(root);
      const pauses = g.history.filter((h) => h.field === 'pause');
      // only an `off` that verifies lifts the pause, so only that one ends the hold
      const lifts = pauses.map((h, i) => (h.value === 'off' && Goal.offHolds(root, h) ? i : -1));
      const inForce = pauses.slice(Math.max(-1, ...lifts) + 1).some((h) => h.owner_stop && h.include_self && Goal.stopStands(root, h));
      return inForce ? (p.by || 'the owner') : null;
    }
    return p.by || 'the owner';
  } catch (err) {
    // the owner's channel fails open (an unreadable pause never keeps the Chief of Staff down); a product role unit fails closed
    return role === 'chief-of-staff' ? null : `its pause could not be read (${firstLine(err)})`;
  }
}

function runSession(root, o, { env = process.env, home = os.homedir(), hostname, execve, resolveBin, now, live, server, cgroupOf, stop, exec, sdFetch, ps, warn = (l) => process.stderr.write(`${l}\n`) } = {}) {
  let team;
  try { team = M.loadManifest(root).team; } catch (err) { return { code: 1, out: `host-manager.js: the team at ${root} could not be read (${firstLine(err)}); no session started.` }; }
  const host = R.hostOf(env, hostname !== undefined ? hostname : os.hostname());
  const hm = unitRoleOf(root, team, host, o.instance);
  // a role retired after its unit was installed: the unit starts nothing and is not restarted for it either, or it
  // would try again until systemd gave up, at every boot
  const retired = !hm && o.instance && M.expandInstances(team).some((x) => x.instance === o.instance && x.role && x.role.retired);
  if (retired) return { code: ALREADY_RUNNING, out: `host-manager.js: ${o.instance} is retired in team.json of ${root}; no session started, and the unit does not restart it. Turn the unit off: systemctl --user disable --now ${roleUnitName(root, o.instance)}` };
  if (!hm) return { code: 1, out: `host-manager.js: team.json of ${root} has no ${o.instance ? `instance ${o.instance} whose session a plugin unit serves (${UNIT_ROLES.join(', ')})` : `host manager on host "${host}"`}; no session started.` };
  const heldBy = heldByStop(root, M.canonicalRoleId(hm.role.id));
  if (heldBy) return { code: ALREADY_RUNNING, out: `host-manager.js: ${hm.instance} is not started: the owner stopped the team (${heldBy}); the unit does not restart it. The owner's Yes to goal.js's resume question lifts it.` };
  const name = unitSessionName(team, hm, host);
  const row = M.canonicalRoleId(hm.role.id) === HM.ROLE ? SESSION_ROW : ROLE_SESSION_ROW;
  const a = sessionArgs(root, team, hm.instance, { env, home, host, name, row, now });
  if (a.modeSkip) return { code: 1, out: `host-manager.js: ${a.modeSkip}; no session started.` };
  // One live session per role (lib/one-session.js, hjx.1.6.17): a host-manager session already live in its
  // role directory or under its own name <instance>@<host> is never given a second one beside it, and
  // none is started while the open sessions cannot be read. A live one is a success the unit does not
  // restart (ALREADY_RUNNING); a list that cannot be read is a failure Restart= tries again.
  const OS = require('./lib/one-session.js');
  const listed = sessionsNow({ env, live });
  if (!Array.isArray(listed)) return { code: 1, out: `host-manager.js: the open sessions could not be listed (claude agents --json), so a start could put a second ${M.canonicalRoleId(hm.role.id) === HM.ROLE ? 'host manager' : `session of ${hm.instance}`} beside a live one; nothing was replaced and no session started.` };
  const match = hostManagerMatch([a.roleDir], [name]);
  const running = listed.filter(match);
  const already = { code: ALREADY_RUNNING, out: `host-manager.js: ${hm.instance} already runs as ${OS.described(running)}; no second session started.` };
  const ex = execve !== undefined ? execve : (typeof process.execve === 'function' ? process.execve.bind(process) : null);
  const noExec = { code: 1, out: `host-manager.js: run-session needs node 22.15 or later (process.execve), so that claude is the unit's own process; this is node ${process.version}. No session started.` };
  const bin = env.DELIVERY_CLAUDE_BIN || 'claude';
  const fileOf = () => (resolveBin || ((b) => resolveOnPath(b, env)))(bin);
  const noBin = { code: 1, out: `host-manager.js: ${bin} is not on PATH (${env.PATH || 'unset'}); no session started.` };
  let replaced = '';
  // only a run inside the host manager's own unit replaces a session running outside it (outsideUnit reads
  // this process's cgroup); otherwise a stale holder (lib/one-session.js: idle, the instance's only open
  // session, not live on the roster) is replaced by the role's own unit, the owner told first what is lost
  // (team-runtime-25). A busy or live session keeps exit 3.
  if (running.length) {
    const out = outsideUnit(running, { server, cgroupOf, roleDir: a.roleDir, home, exec });
    if (!out || !ex || !fileOf()) {
      const holder = staleReplace(root, { hm, a, running, match, already, name, row, env, live, now, server, cgroupOf, stop, home, sdFetch, warn, canStart: () => Boolean(ex && fileOf()) });
      if (!holder) return already;
      if (holder.result) return holder.result;
      replaced = holder.replaced;
    } else {
      // the one live host-manager session runs outside this unit: replaced only when idle on a fresh read,
      // and only once this run can start claude in its place; anything else is the live host manager left alone
      const again = sessionsNow({ env, live });
      if (!Array.isArray(again)) return already;
      const fresh = again.find((s) => s && s.sessionId === out.session.sessionId);
      const others = again.filter((s) => match(s) && s.sessionId !== out.session.sessionId);
      if (!fresh || fresh.status !== 'idle' || others.length) return already;
      // a replace stops a running session: read the unit's directory entry first; unreadable, it is not made
      const sdg = require('./lib/service-directory.js').beforeChange(HM.UNIT, { action: 'replace', running: true, fetch: sdFetch });
      if (!sdg.ok) return { code: ALREADY_RUNNING, out: `${already.out} It is not replaced: ${sdg.why}.` };
      if (!(stop || require('./team-revive.js').stopServer)(out.server, out.session.pid)) return { code: 1, out: `host-manager.js: the host-manager session ${out.session.sessionId} runs outside ${HM.UNIT}, and its Remote Control server (pid ${out.server}) did not stop; no session started.` };
      R.record(root, { type: 'host-manager-replaced', at: now || new Date().toISOString(), instance: hm.instance, server: out.server, pid: out.session.pid || null, session: out.session.sessionId, ...(out.leftover ? { leftover: true } : {}) });
      replaced = `host-manager.js: replaced the host-manager session ${out.session.sessionId}, whose Remote Control server (pid ${out.server}) ${out.leftover ? `ran in ${HM.UNIT}'s cgroup as a leftover, not its main process` : 'ran in no unit'}: stopped while idle, and the unit's own session starts.`;
    }
  }
  // the host's role-session limit (lib/host-capacity.js, team-runtime-26): a session that replaces one it
  // stopped adds no server; a fresh start is counted first, and over the limit, or with no count, none starts
  if (!replaced) {
    const HC = require('./lib/host-capacity.js');
    const cap = HC.check({ team, running: HC.serversRunning({ ps }), what: hm.instance });
    if (!cap.ok) return { code: 1, out: `host-manager.js: ${cap.line}` };
  }
  if (!ex) return noExec;
  const file = fileOf();
  if (!file) return noBin;
  const note = [replaced, a.dropped ? `host-manager.js: the recorded session ${a.dropped} ${a.why}, so it is not reattached again: a new server that stays up.` : ''].filter(Boolean).join('\n');
  // recorded before the exec, which does not return: the pid is claude's from here on
  R.record(root, { type: row, at: now || new Date().toISOString(), instance: hm.instance, pid: process.pid, session_id: a.sessionId, args: a.args, ...(a.dropped ? { dropped: a.dropped, why: a.why } : {}) });
  if (note) process.stderr.write(`${note}\n`);
  // the unit's WorkingDirectory is the role directory, which execve keeps
  ex(file, [path.basename(bin), ...a.args], require('./lib/fresh-session-env.js').compactEnv(env, team));
  return { code: 0, out: note };
}

// restart and tick start sessions and host jobs: in a role session they are the host manager's alone.
// install changes the machine's own units: never from a role session.
// Which session runs the command is read from the processes above it (lib/session-identity.js): the role judged
// is that session's own, whatever DELIVERY_ROLE_ID the command carries (a builder's `DELIVERY_ROLE_ID=host-manager
// host-manager.js restart` was the host manager's before). The command's variables and the marker in its directory
// are read only where no role session is above, where they can only refuse. procs: tests.
// A role session's unit starts its session with run-session: that command has no role session above it, because
// it is what starts one. It is told from a command some session started detached inside the unit by the unit's
// main process: the start command is that process or runs under it (the project's launcher starts the script
// as its child), and a detached command has left it. The unit must be the one of the instance it is asked to run.
// The role of the instance is the one the project's team.json gives it (--project), never read off the instance's
// name: a host manager instance named for its machine (host-manager-pc) is still the host manager. Read off the
// name, its unit's own start was refused and the unit restarted without end (sixth finding of the review of
// 0.65.24). A manifest that cannot be read, or does not list the instance, leaves the name (run-session then finds
// no such instance and starts nothing).
function instanceRoleId(project, instance) {
  try {
    const x = project ? M.expandInstances(M.loadManifest(path.resolve(project)).team).find((i) => i.instance === instance) : null;
    if (x) return M.canonicalRoleId(x.role.id);
  } catch (err) { /* the name, below */ }
  return M.canonicalRoleId(instance);
}
// Which process is the unit's main one is asked by the library (lib/session-identity.js unitStarted: systemctl from
// a fixed place with a fixed environment, a short limit), and where the service manager cannot be asked or has no
// answer yet, the mark it leaves on what it starts is taken. procs: the processes, as identify read them.
function unitOwnStart(sid, instance, procs, project = null) {
  if (!sid || sid.kind !== 'unclear' || !sid.noSessionInUnit || !sid.unit || !instance || !Array.isArray(sid.pids)) return false;
  const SI = require('./lib/session-identity.js');
  if (!SI.unitIsFor(sid.unit, instance, instanceRoleId(project, instance))) return false;
  return SI.unitStarted(procs, sid.pids, sid.unit);
}

function refusal(cmd, cwd, env, who, instance, { procs, project } = {}) {
  const SI = require('./lib/session-identity.js');
  const P = procs || SI.defaultProcs();
  const sid = SI.identify({ procs: P });
  if (cmd === 'run-session' && unitOwnStart(sid, instance, P, project)) return null;
  const role = WD().roleContext(cwd, env, { identity: sid, writes: true });
  if (!role) return null;
  if (cmd === 'install-role') return `host-manager.js: install-role writes this machine's user units and runs from a shell outside any role session (${role}); start.js --launch --keep-alive runs it.`;
  if (cmd === 'install-front-door') return `host-manager.js: install-front-door writes this machine's user units and runs from a shell outside any role session (${role}); the owner installs it with start.js --migrate --apply.`;
  if (cmd === 'install') return `host-manager.js: install writes this machine's user units and runs from a shell outside any role session (${role}); watchdog.js install --apply runs it too, and so does each run of the watchdog's host job when the units are missing.`;
  // The role judged is the session's own. With no role session above, the role the command's variables and
  // directory name is judged only where "outside" is established (a shell, the host job, a plain session): there
  // it can only refuse. Where it is not (a sandbox, a session hosted inside a role session's unit, processes that
  // cannot be read) nothing the command says is read: DELIVERY_ROLE_ID=host-manager there, or the Chief of Staff's
  // variables a hosted session inherits, let restart, tick and run-session through (second review of 0.65.24).
  const id = sid.kind === 'role' ? sid.roleId : SI.outside(sid) ? (who && who.roleId) || env.DELIVERY_ROLE_ID || M.canonicalRoleId(env.DELIVERY_ROLE) || null : null;
  if (id === HM.ROLE) return null;
  if (cmd === 'install-front-door-on-record') return `host-manager.js: installing the front door on the owner's record is the host manager's (${role}${id ? `, role ${id}` : ''}); message the host manager with the record id.`;
  // the Chief of Staff's own unit runs run-session in its role directory, for that role alone
  if (cmd === 'run-session' && id && id !== HM.ROLE && UNIT_ROLES.includes(id) && instance && instanceRoleId(project, instance) === id && (sid.kind !== 'role' || sid.instance === instance)) return null;
  return `host-manager.js: ${cmd} is the host manager's (${role}${id ? `, role ${id}` : ''}); message the host manager with what is down.`;
}

function main(argv, { cwd = process.cwd(), env = process.env, who, ...deps } = {}) {
  let o;
  try { o = parse(argv); } catch (err) { return { code: 2, out: `host-manager.js: ${err.message}\n${USAGE}` }; }
  const [cmd] = o._;
  if (!['status', 'directory', 'restart', 'tick', 'install', 'install-role', 'install-front-door', 'run-session'].includes(cmd) || o._.length > 1) return { code: 2, out: USAGE };
  // the front door's dry run reads and prints only, so it runs anywhere (the Reality Checker's check);
  // the install itself is refused in a role session
  if (cmd !== 'status' && cmd !== 'directory' && !(cmd === 'install-front-door' && o.dryRun)) {
    const me = who || (() => { try { return require('./lib/gate-context.js').whoAmI({ cwd, env, procs: deps.procs }); } catch (err) { return {}; } })();
    const no = refusal(cmd, cwd, env, me, o.instance, { procs: deps.procs, project: o.project });
    if (no) return { code: 1, out: no };
  }
  const d = { env, cwd, who, ...deps };
  if (cmd === 'run-session') {
    if (!o.project || !o.instance) return { code: 2, out: `host-manager.js: run-session needs --project <root> and --instance <id>\n${USAGE}` };
    return runSession(path.resolve(o.project), o, d);
  }
  if (cmd === 'install-role') {
    if (!o.project) return { code: 2, out: `host-manager.js: install-role needs --project <root> (the team whose Chief of Staff it serves)\n${USAGE}` };
    return installRole(path.resolve(o.project), o, d);
  }
  if (cmd === 'install-front-door') {
    if (!o.project) return { code: 2, out: `host-manager.js: install-front-door needs --project <root> (the team whose ledger records a directory that cannot be reached)\n${USAGE}` };
    return installFrontDoor(path.resolve(o.project), o, d);
  }
  if (cmd === 'install') {
    if (!o.project) return { code: 2, out: `host-manager.js: install needs --project <root> (the team whose manifest holds the host manager)\n${USAGE}` };
    return install(path.resolve(o.project), o, d);
  }
  if (cmd === 'directory') return directory({ json: o.json, sdFetch: d.sdFetch });
  if (cmd === 'status') {
    const r = status(d);
    return { code: 0, out: o.json ? JSON.stringify({ teams: r.read.teams, units: r.read.units, unavailable: r.read.unavailable }, null, 2) : r.lines.join('\n') };
  }
  if (cmd === 'restart') {
    // the owner's restart (everyTeam) restarts every running role holding work and every host job;
    // --down-only, for a request from anyone else, keeps the tick's rule: only what is down or silent
    const r = restart(d, undefined, { everyTeam: !o.downOnly });
    return { code: 0, out: o.json ? JSON.stringify({ plan: r.plan, lines: r.lines, teams: r.after.teams, units: r.after.units, unavailable: r.after.unavailable }, null, 2) : r.lines.join('\n') };
  }
  return tick(d);
}

module.exports = { jobUnits, readUnit, heldByStop, lingerLine, UNIT_ROLES, registerUnits, installFrontDoor, frontDoorPlan, roleUnitName, roleUnitFiles, installRole, liveHostManager, main, read, status, restart, tick, install, installTarget, runSession, sessionArgs, unitFiles, refusal, deliverAlert, lastPassOf, factsOf, sessionsNow, POLL_EVERY_MS, POLL_MAX_MS };

if (require.main === module) {
  let r;
  // the real processes above this one, whatever a module loaded before this script may have set
  try { r = main(process.argv.slice(2), { procs: require('./lib/session-identity.js').realProcs() }); } catch (err) { r = { code: 2, out: `host-manager.js: ${err.message}\n${USAGE}` }; }
  (r.code ? process.stderr : process.stdout).write(`${r.out}\n`);
  process.exitCode = r.code;
}

#!/usr/bin/env node
// scripts/watchdog.js — the stall alarm and the wake (R-04, R-43, R-25); lib/watchdog.js holds the rules.
//   watchdog.js check [--json] [--project <root>]   the stalls in plain lines (an idle team, a bead in
//                                                   progress with nothing moving, a ready P0 unclaimed over
//                                                   an hour, a session stopped on a usage limit and when it
//                                                   resumes) and tight gh polling; each is a warning in
//                                                   the ledger. Never pauses or blocks anything. A message
//                                                   or a step handed to a role (lib/inbox.js, lib/handoff.js)
//                                                   is listed too: a handover, not a warning.
//   watchdog.js pass [--record] [--json] [--project <root>]
//                                                   the Delivery Manager's pass (lib/role-watch.js): its own
//                                                   waiting work first, then each role instance holding work
//                                                   (running, moving, wasted wakes today) with one action for
//                                                   each that fails a check. --record keeps the pass and notes
//                                                   each action on the held bead. Runs in a role session.
//   watchdog.js wake [--dry-run] [--project <root>] wakes the session each due stall names, within the
//                                                   caps (one wake per session an hour, six a day, a doubling
//                                                   wait per stall); a usage-limit wake waits for the reset.
//                                                   `claude --resume <id> -p` in the role directory, or a message
//                                                   to the role's live session; logged in .delivery/watchdog/
//   watchdog.js run [--project <root>]              sweep test leftovers, check, then wake, under one lock: what the host job runs
//                                                   Each run then starts the team's missing role sessions while work is in flight (team-revive.js)
//                                                   Each run also brings every team of the host onto the released plugin, at
//                                                   most hourly (autoUpgrade below), the one route that installs a release
//                                                   Each run installs the host manager's units when they are missing and this
//                                                   team has a prepared host-manager instance on this host (host-manager.js
//                                                   install, one row in revive.ndjson), and starts its unit when it is down
//   watchdog.js install [--every 15m] [--apply] [--project <root>]
//                                                   the host job (launchd on macOS, a systemd user timer
//                                                   or cron on Linux) that runs `run`; prints what it would
//                                                   write unless --apply. Never installed automatically.
//                                                   --apply also adds the project to the machine's team list
//                                                   and installs the host manager when it is missing
//                                                   (host-manager.js install)
//   watchdog.js uninstall [--project <root>]        removes that job; nothing to remove is not an error
// wake and run are refused to a role session, and in a role directory or with a role session's variables. install
// and uninstall are allowed to the Chief of Staff's and the host manager's session only, for their own project and
// the products they serve (--project names one; the committed team.json's served_by decides); every other role is
// refused. Which session runs a command is read from the processes above it (lib/session-identity.js), never from
// the command's own environment or directory, which may only take a power away.
// Exit codes: 0 ok (a stall is not an error); 1 refused; 2 usage.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const WD = require('./lib/watchdog.js');
const { whoAmI } = require('./lib/gate-context.js');
const SI = require('./lib/session-identity.js');
const LAUNCHER = require('./lib/launcher.js');
const KICK = require('./lib/kick.js');

const USAGE = 'usage: watchdog.js check [--json] | watchdog.js pass [--record] [--json] | watchdog.js wake [--dry-run] | watchdog.js run | watchdog.js install [--every 15m] [--apply] | watchdog.js uninstall   (each takes --project <root>)';
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const RUN_LOCK_STALE_MS = 20 * 60e3;
// a kicked run waits this long for another run's lock; passes one run takes for kicks that came meanwhile
const KICK_LOCK_WAIT_MS = 60e3;
const KICK_PASSES = 3;
const KEEP_WAKE_LOGS = 50;

function parse(argv) {
  const o = { _: [], json: false, apply: false, dryRun: false, record: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--apply') o.apply = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--record') o.record = true;
    else if (['--project', '--every'].includes(a)) { if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(`${a} needs a value`); o[a.slice(2)] = argv[++i]; }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else o._.push(a);
  }
  return o;
}

// A role session never wakes another session (R-42), and installs the job only as the Chief of Staff or the host manager
// (main). Why this command counts as a role session's, or null: a role session is above it (lib/session-identity.js:
// the Claude Code process that runs it was started in a role folder), or one is above it and its role cannot be
// established; else what the command's own environment and directory say (a role variable, a role marker in or
// above the directory). Those two only ever refuse: with every one of them blank, a role session's command is
// still a role session's. deps: procs (tests), or identity (one already read).
// writes: the caller is about to change what a run from outside any session may change and a role session may not
// (units, sessions, a launcher that is not the plugin's). Then a run whose "outside" is not established counts too
// (lib/session-identity.js hidden: a sandbox any session can make, a session hosted inside a role session's unit).
function roleContext(cwd, env, { procs, identity, writes = false } = {}) {
  const id = identity || SI.identify(procs ? { procs } : {});
  if (id.kind === 'role') return `the role session of ${id.instance} in ${id.roleDir} runs this command`;
  if (id.kind === 'unclear') return id.why;
  // for a write, why "outside" is not established comes first: it holds whatever the command's variables say
  return (writes ? SI.hidden(id) : null) || SI.signs(cwd, env);
}

// A read of the record that fails is tried once more in the same pass, and the second try waits longer: a slow
// tracker fails a second try with the same limit for the same reason (hjx.1.6.25)
const READ_MS = [10000, 30000];
function check(root, { bd, storeFor, now, team, rows, record = true, live, pulls, reds }) {
  const open = storeFor || ((timeoutMs) => bd || require('./lib/bd.js').makeBd({ cwd: root, timeoutMs }));
  let res;
  for (const ms of READ_MS) {
    res = WD.read(root, { bd: open(ms), now, team, rows, live, pulls, reds });
    if (!res.unreadable) break;
  }
  if (record && !res.unreadable) WD.recordAll(root, res, res.polls, { now });
  // a red pull request somebody was told of is green: a later head of it that is still tested holds nobody (lib/red-prs.js)
  if (record && !res.unreadable) for (const pr of res.redOver || []) WD.log(root, { type: 'red-over', at: now || new Date().toISOString(), pr });
  // a handed-over step the record shows taken is closed here, with no wake (lib/handoff.js); a file
  // another writer holds is left for the next pass, which closes it then: the pass itself goes on
  if (record && !res.unreadable && res.handoffsDone && res.handoffsDone.length) {
    try { require('./lib/handoff.js').markDone(root, res.handoffsDone, now); } catch (err) { res.note = `the handoffs the record closed stay open until the next pass (${String(err.message).split('\n')[0]})`; }
  }
  return res;
}

// The automatic job in one line, so a person can see that it is alive: when it last ran and what that pass did
// (written at the end of each run), or that it is not installed.
const PASS_FILE = 'last-pass.json';
function jobLine(root) {
  let last = null;
  try { last = JSON.parse(fs.readFileSync(path.join(root, WD.REL, PASS_FILE), 'utf8')); } catch (err) { last = null; }
  const ran = last && Number.isFinite(Date.parse(last.at)) ? `last ran at ${WD.clock(Date.parse(last.at))} and ${last.did}` : null;
  if (!WD.installedJob(root)) return `The automatic job is not installed here, so it wakes nobody${ran ? `; it ${ran}` : ''}.`;
  return ran ? `The automatic job ${ran}.` : 'The automatic job is installed. No pass recorded yet.';
}
function notePass(root, res, woke, { now, first }) {
  const who = woke.map((l) => (/^Woke (\S+)/.exec(l) || [])[1]).filter(Boolean);
  const did = res.unreadable ? "could not read the record, so the team's state is unknown" : res.paused ? 'woke nobody: the owner has paused the work'
    : `${who.length ? `woke ${[...new Set(who)].join(', ')}` : 'woke nobody'} (${res.stalls.length} waiting, ${(res.unreadableParts || []).length} not readable)`;
  if (!first && !who.length) return; // a second look within one run: what the first one did stands
  try { fs.writeFileSync(path.join(root, WD.REL, PASS_FILE), `${JSON.stringify({ at: now || new Date().toISOString(), did })}\n`); } catch (err) { /* the pass itself went on */ }
}

function checkLines(res) {
  // quiet is a failure: a pass that read nothing cannot say the team is fine, or that nothing has stalled
  if (res.unreadable) return [`Watchdog: the record could not be read after a second try (${res.unreadable}), so the team's state is unknown: whether anything is waiting cannot be said. Check: bd where`, ...(res.told ? [res.told] : [])];
  if (res.paused) return [`Paused by the owner (${res.paused === true ? 'a verified pause' : res.paused}): no stall is raised and nobody is woken.`];
  const lines = [...(res.redTold || []), ...res.stalls].map((s) => s.line);
  lines.push(...res.polls.map((p) => p.line));
  // a part of the record that could not be read is said, so the pass never reads as "work is moving" (bqj)
  lines.push(...WD.unreadLines(res));
  lines.push(...(res.handedOn || []));
  if (res.note) lines.push(`Note: ${res.note}.`);
  if (!lines.length) lines.push('No stall: work is moving.');
  if (res.calm) lines.push(res.calm); // said, and it is no stall
  return lines;
}

// The Delivery Manager's pass: read-only unless --record, which keeps the pass row and notes each
// action on the bead it names. Unreadable data is a line that says so, never a healthy team.
function rolePass(root, o, { bd, now, team, rows, env = {}, live, caller, pulls, reds }) {
  const RW = require('./lib/role-watch.js');
  const store = bd || require('./lib/bd.js').makeBd({ cwd: root, timeoutMs: 10000 });
  // the sessions open on this host decide which builders are live (lib/one-session.js liveOf)
  const open = live !== undefined ? live : liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env);
  const facts = RW.read(root, { bd: store, now, team, rows, live: open, pulls, reds });
  // the record notes, assigns and messages as the manager: a role session of another instance only reads
  // the pass (nothing else refuses it)
  // caller: the instance of the role session that runs this, read from the processes above it (main); the
  // environment's role only where no role session is above
  const by = caller || env.DELIVERY_ROLE;
  if (o.record && by && !facts.unreadable && by !== facts.dm) return { code: 1, out: `watchdog.js: pass --record is ${facts.dm}'s; ${by} runs watchdog.js pass to read it and messages ${facts.dm}` };
  const res = facts.unreadable ? facts : RW.pass(facts);
  const rec = o.record ? RW.record(root, res, { bd: store, actor: env.BEADS_ACTOR }) : null;
  if (o.json) return { code: 0, out: JSON.stringify({ ...res, noted: rec ? rec.noted : null }, null, 2) };
  const out = RW.lines(res);
  if (rec && rec.noted.length) out.push(`Noted on ${rec.noted.join(', ')}.`);
  if (rec && rec.team) out.push(res.team.kind === 'assign' ? `Assigned ${res.team.bead} to ${res.team.to} and messaged it.` : res.team.kind === 'raise-cap' ? `Asked ${res.team.to} for the owner to raise builders_cap to ${res.team.count}.` : res.team.roster ? `Told ${res.team.to} how builder ${res.team.count} is added; the pass after it registers assigns ${res.team.bead} to it.` : `Asked ${res.team.to} to add builder ${res.team.count}; the next pass assigns ${res.team.bead} to it.`);
  return { code: 0, out: out.join('\n') };
}

// the sessions open on this host (`claude agents --json`), or null when that cannot be read
function liveSessions(bin, env, { timeout = 10000, killSignal } = {}) {
  try {
    const out = require('child_process').execFileSync(bin, ['agents', '--json'], { env, encoding: 'utf8', timeout, killSignal, stdio: ['ignore', 'pipe', 'ignore'] });
    const j = JSON.parse(out);
    return Array.isArray(j) ? j : null;
  } catch (err) { return null; }
}

// The wake runs under lib/wake-run.js, which stops it after WAKE_TIMEOUT_H (DELIVERY_WAKE_TIMEOUT_MIN may
// only shorten it); the pid logged is the supervisor's, alive exactly as long as the wake.
function wakeLimitMs(env) {
  const asked = Number(env.DELIVERY_WAKE_TIMEOUT_MIN) * 60e3;
  return Number.isFinite(asked) && asked > 0 ? Math.min(asked, WD.WAKE_TIMEOUT_H * 3600e3) : WD.WAKE_TIMEOUT_H * 3600e3;
}
const defaultDeliver = (socket, text) => require('./lib/session-message.js').deliver(socket, text);
// The wake's supervisor and its session run in a scope of their own (lib/role-scope.js), never in the
// host job's service: a woken session there shared the service's TasksMax (hjx.1.6.10.1.2). systemd-run
// --scope execs its command, so the pid is still the supervisor's.
// Returns the supervisor's pid, or null when nothing started (systemd-run refused the scope and the role
// had a live session by then, or the sessions could not be listed again): no wake to log.
function spawnWake(bin, args, { cwd, env, logPath, systemdRun, spawn, settle, stillMissing, sdFetch }) {
  const r = require('./lib/role-scope.js').startRole(process.execPath, [path.join(__dirname, 'lib', 'wake-run.js'), String(wakeLimitMs(env)), bin, ...args], { instance: env.DELIVERY_ROLE, env, cwd, logPath, systemdRun, spawn, settle, stillMissing, sdFetch });
  if (!r.pid && r.refused) { try { fs.appendFileSync(logPath, `watchdog: systemd-run refused scope ${r.refused}, and no plain start followed: ${r.why}\n`); } catch (e) { /* the log is best effort */ } }
  else if (!r.pid && r.inUnit) { try { fs.appendFileSync(logPath, `watchdog: not started: ${r.why}\n`); } catch (e) { /* the log is best effort */ } }
  if (r.directoryHeld) { try { fs.appendFileSync(logPath, `watchdog: scope ${r.unit} is not registered with the service directory: ${r.directoryHeld}\n`); } catch (e) { /* the log is best effort */ } }
  return r.pid;
}

// the newest KEEP_WAKE_LOGS wake logs stay; the rest go
function pruneWakeLogs(root) {
  const dir = path.join(root, WD.REL, 'logs');
  try {
    const files = fs.readdirSync(dir).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const x of files.slice(KEEP_WAKE_LOGS)) fs.unlinkSync(path.join(dir, x.f));
  } catch (err) { /* no logs yet */ }
}

// The mode a wake runs in: team.json permission_mode (start.js records it); for a team recorded before
// that field existed, the mode the session itself started in (the first permissionMode its transcript
// records), so a wake never runs with more than the owner chose; auto, start.js's default, when neither
// says. An unreadable team.json or a value claude would refuse is no wake at all, with the reason:
// claude exits on an invalid mode, and the wake would be logged and its messages marked delivered.
const MODES = ['default', 'acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'];
function teamOf(root) {
  try { return { team: require('./lib/manifest.js').loadManifest(root).team }; } catch (err) { return { unreadable: String(err.message || err).split('\n')[0].slice(0, 120) }; }
}
function startedMode(file) {
  if (!file) return null;
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(256 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const m = /"permissionMode":"([A-Za-z]+)"/.exec(buf.slice(0, n).toString('utf8'));
    return m && MODES.includes(m[1]) ? m[1] : null;
  } catch (err) { return null; }
}
function compactAtProblem(t) {
  const v = t && t.team ? t.team.compact_at_tokens : undefined;
  const F = require('./lib/fresh-session-env.js');
  return v === undefined || F.validCompactAt(v) ? null : `team.json compact_at_tokens ${JSON.stringify(v).slice(0, 40)} is not 0 or a whole number of tokens from ${F.COMPACT_MIN}; using ${F.COMPACT_AT}`;
}

// team.json wake_fresh_above_tokens: the context above which a wake starts a fresh session (0: never)
function freshAboveOf(t) {
  const v = t && t.team ? t.team.wake_fresh_above_tokens : undefined;
  return Number.isInteger(v) && v >= 0 ? v : WD.FRESH_ABOVE;
}
// an owner's limit the watchdog cannot use is said, not silently replaced ("0" as text is not 0)
function freshAboveProblem(t) {
  const v = t && t.team ? t.team.wake_fresh_above_tokens : undefined;
  return v === undefined || (Number.isInteger(v) && v >= 0) ? null : `team.json wake_fresh_above_tokens ${JSON.stringify(v).slice(0, 40)} is not a whole number of tokens; using ${WD.FRESH_ABOVE}`;
}

function wakeMode(t, s) {
  if (t.unreadable) return { skip: `team.json cannot be read (${t.unreadable}), so the team's permission mode is not known; alarm only` };
  const m = t.team.permission_mode;
  if (m !== undefined) return MODES.includes(m) ? { mode: m } : { skip: `team.json permission_mode "${String(m).slice(0, 40)}" is not a Claude Code mode (${MODES.join(', ')}); alarm only` };
  return { mode: startedMode(s && s.transcript) || 'auto' };
}

// A headless claude -p stops the background tasks its turn started 10 minutes after the turn ends
// ("Background tasks still running 10m after the last turn ... stopping them"): the Delivery Manager's
// reviewer subagent was killed mid-review and no verdict was recorded. A wake waits for them; the
// wake's own limit (wake-run.js) still bounds the whole run.
const HEADLESS_WAIT = { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: '0' };

// The supervisors whose own end kicked this run (lib/wake-run.js): each drops its kick from its exit
// handler, while its pid still answers, so a run started at once would read the wake as running and
// hold what it was kicked to hand over until the timer pass. A pid named in a kick has ended.
const endedPids = (kicks) => new Set(kicks.map((k) => Number((/a wake ended \(pid (\d+)\)/.exec(k) || [])[1])).filter((n) => n > 0));

// A wake pid still running, as the host job asks it: not one whose wake ended in this run (its kick
// said so), and that wake by its row's time (lib/watchdog.js pidAlive). It reads a reused or
// unreadable pid the way lib/watchdog.js does (hjx.1.6.20).
function wakeAlive(ended, now) {
  return (pid, since) => !ended.has(pid) && WD.pidAlive(pid, { since, now });
}

// The Chief of Staff who serves the team, in this project or another (served_by), hears once per outage that the
// record cannot be read: at the first failed pass at least 10 minutes after the outage's first, by time and not by
// count, since messages and installs start passes too. A good pass ends the outage. Nothing here reads the tracker:
// the pause is read by itself and the message goes to the live session, else into that project's inbox.
// -> a line for the pass, or null
const OUTAGE_MS = 10 * 60e3;
function tellUnread(root, res, { team, now, env = process.env, live, deliver = defaultDeliver }) {
  const at = now || new Date().toISOString();
  const rows = WD.logRows(root).filter((r) => /^record-(unreadable|told|readable)$/.test(r.type));
  const since = rows.slice(rows.map((r) => r.type).lastIndexOf('record-readable') + 1);
  if (!res.unreadable) {
    if (since.length) WD.log(root, { type: 'record-readable', at });
    return null;
  }
  const first = since.find((r) => r.type === 'record-unreadable');
  if (!first) { WD.log(root, { type: 'record-unreadable', at, why: res.unreadable }); return null; }
  if (since.some((r) => r.type === 'record-told') || Date.parse(at) - Date.parse(first.at) < OUTAGE_MS) return null;
  if (require('./lib/goal.js').activePause(root, { warn: false }).paused) return null;
  let chief = 'the Chief of Staff';
  try {
    const M = require('./lib/manifest.js');
    const served = M.servingProject(team);
    if (served) { const ok = require('./lib/owner-stop.js').servedBy(root, served); if (!ok.ok) throw new Error(ok.why); }
    const there = served || root;
    chief = WD.chiefOf(served ? M.loadManifest(served).team : team);
    const message = `The watchdog (a host job) of the team at ${root}: it could not read the team's record since ${WD.clock(Date.parse(first.at))} (${res.unreadable}), so the team's state is unknown: it cannot say whether anything is waiting, and it wakes nobody there until it can read it. Check: bd where, in that folder.`;
    let how = 'message';
    let sent = false;
    try {
      const dir = (require('./lib/roster.js').readRoster(there).instances[chief] || {}).role_dir;
      const s = dir ? (live || []).find((x) => x && x.cwd === dir && x.pid) : null;
      sent = Boolean(s) && deliver(require('./lib/session-message.js').socketOf(Number(s.pid), env), message).ok;
    } catch (err) { sent = false; }
    if (!sent) { require('./lib/inbox.js').queue(there, { to: chief, from: 'watchdog', summary: UNREAD_SUMMARY, message, at }); how = 'kept'; }
    WD.log(root, { type: 'record-told', at, to: chief, project: there, how });
    if (how === 'message') return `Told ${chief} that the record cannot be read.`;
    return `Kept for ${chief}${served ? ` in the inbox of ${served}` : ''}: the record cannot be read. ${served ? 'The automatic job there' : 'This job'} wakes or starts that session with it, if it is on the roster.`;
  } catch (err) { return `${chief} could not be told that the record cannot be read (${String(err.message || err).split('\n')[0].slice(0, 200)}); the next pass tries again.`; }
}

// A message kept for the Chief of Staff about a record nobody can read (this team's, or a served one's) cannot wait
// for a pass that reads: that pass may be days away. This one wakes or starts them from the inbox and the roster
// alone, with whatever else waits for them; no other role and no work is woken for. -> [line]
const UNREAD_SUMMARY = 'a team record cannot be read';
function wakeForUnread(root, { team, now, live, ...deps }) {
  try {
    if (require('./lib/goal.js').activePause(root, { warn: false }).paused) return [];
    // only the Chief of Staff is ever sent this summary, so it picks their inbox
    const messages = require('./lib/inbox.js').pending(root).filter((m) => m.entries.some((e) => e.summary === UNREAD_SUMMARY));
    if (!messages.length) return [];
    const sessions = WD.sessions(root, { team, live, now });
    // a usage limit not yet over goes along: without it the session is woken before the reset, and the message is
    // marked handed over to a turn that never runs
    const stalls = WD.stalls({ sessions, messages, team, now }).stalls.filter((s) => s.kind === 'message' || (s.kind === 'limit' && !s.due));
    return wake(root, { stalls, sessions }, { now, live, ...deps }).filter((l) => l !== 'Nothing to wake.');
  } catch (err) { return [`${UNREAD_SUMMARY}: the message kept for the Chief of Staff was not handed over (${String(err.message || err).split('\n')[0].slice(0, 200)}); the next pass tries again.`]; }
}

function wake(root, res, { now, dryRun, env = process.env, live, spawn = spawnWake, ended = new Set(), deliver = defaultDeliver, stopWake = WD.stopWake, home = os.homedir(), sdFetch, versionProblem }) {
  const at = now || new Date().toISOString();
  if (res.unreadable || res.paused) return [];
  // a wake row is stamped at its spawn, not at the pass start: the check reads the supervisor's start
  // against the row (lib/watchdog.js pidAlive), and the reads and spawns before it take real time. A run
  // given its clock (a test, a replay) keeps that clock exactly, so its gates read as it set them.
  const spawnStamp = () => (now ? at : new Date().toISOString());
  const p = WD.plan(res, { root, now: at, alive: wakeAlive(ended, at) });
  const lines = [];
  const bin = env.DELIVERY_CLAUDE_BIN || 'claude';
  const open = p.wakes.length ? (live !== undefined ? live : liveSessions(bin, env)) : null;
  const rows = WD.logRows(root);
  const manifest = p.wakes.length ? teamOf(root) : null;
  const limitProblem = freshAboveProblem(manifest);
  // the version this job runs is the installed one (the job runs the user's current plugin, 0.43.4)
  const installed = require('./lib/version-target.js').wanted(env, home);
  const held = Boolean((require('./lib/version-target.js').readTarget(env, home) || {}).version);
  if (limitProblem) lines.push(`Warning: ${limitProblem}.`);
  const compactProblem = compactAtProblem(manifest);
  if (compactProblem) lines.push(`Warning: ${compactProblem}.`);
  for (const w of p.wakes) {
    const s = res.sessions.find((x) => x.instance === w.target) || null;
    const wm = wakeMode(manifest, s);
    let c = wm.skip ? { skip: wm.skip } : WD.wakeCommand(s, w.prompt, open, wm.mode, { freshAbove: freshAboveOf(manifest), installed, held, prefix: manifest && manifest.team ? manifest.team.prefix : null, unit: s && s.roleDir ? require('./lib/team-revive.js').remoteControlUnitFor(s.roleDir, { home }) : null });
    // A wake that starts a process (a resume or a fresh session) never starts from a role folder on a different plugin
    // version than the team's newest, or with none installed (owner rule, 2026-12-21: mixed versions are never allowed);
    // a version that cannot be read holds it too. A message to a session already live starts nothing, so it goes on.
    if (!c.skip && c.mode !== 'message' && s && s.roleDir) {
      let why;
      try { why = (versionProblem || ((dir) => require('./lib/team-versions.js').startProblem(root, dir, { config: require('./lib/team-revive.js').configDirOf(env, home), env, home })))(s.roleDir); } catch (err) { why = `its plugin version could not be read (${String((err && err.message) || err).split('\n')[0].slice(0, 120)}), so it is not woken`; }
      why = why || require('./lib/break-glass.js').stoppedUntil(root, w.target, { env, home, now });
      if (why) c = { skip: why };
    }
    if (c.skip) {
      lines.push(`Not woken: ${w.target}: ${c.skip}. ${w.lines[0]}`);
      // one skip row an hour per session keeps the log short while a session is busy
      const lastSkip = rows.filter((r) => r.type === 'skip' && r.instance === w.target).pop();
      if (!dryRun && (!lastSkip || Date.parse(at) - Date.parse(lastSkip.at) >= WD.WAKE_EVERY_MS)) WD.log(root, { type: 'skip', at, keys: w.keys, instance: w.target, reason: c.skip });
      continue;
    }
    if (c.mode === 'message') {
      // the role's session is live and idle: the wake goes to it as a message, and no session is started
      const target = require('./lib/one-session.js').described([c.session]);
      const twice = c.twice ? ` (it runs twice: ${c.twice})` : '';
      if (dryRun) { lines.push(`Would message ${w.target}'s live session ${target}${twice}: ${w.lines[0]}`); continue; }
      const SM = require('./lib/session-message.js');
      const d = deliver(SM.socketOf(Number(c.session.pid), env), w.prompt);
      if (!d.ok) {
        const why = `its session ${target} is live, and the wake could not be handed to it (${d.why}); no second session is started`;
        lines.push(`Not woken: ${w.target}: ${why}${twice}. ${w.lines[0]}`);
        const lastSkip = rows.filter((r) => r.type === 'skip' && r.instance === w.target).pop();
        if (!lastSkip || Date.parse(at) - Date.parse(lastSkip.at) >= WD.WAKE_EVERY_MS) WD.log(root, { type: 'skip', at, keys: w.keys, instance: w.target, reason: why });
        continue;
      }
      // logged as a wake, so the hourly and daily caps and the doubling hold; no pid: nothing runs for it
      WD.log(root, { type: 'wake', at, keys: w.keys, instance: w.target, session: c.session.sessionId || null, mode: 'message', msg_id: d.msgId, prompt: w.prompt, pid: null });
      for (const dl of w.delivers || []) require('./lib/inbox.js').markDelivered(root, dl.to, dl.upTo);
      let keptM = '';
      if (w.handoffs && w.handoffs.length) { try { require('./lib/handoff.js').markDelivered(root, w.handoffs, at); } catch (err) { keptM = ` (its handoff stays open until the next pass: ${String(err.message).split('\n')[0]})`; } }
      lines.push(`Woke ${w.target} (message to its live session ${target})${twice}: ${w.lines.join(' ')}${keptM}`);
      continue;
    }
    const shown = `${bin} ${c.args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`;
    if (dryRun) { lines.push(`Would wake ${w.target} (${c.mode}) in ${s.roleDir}: ${shown}`); continue; }
    const logPath = path.join(root, WD.REL, 'logs', `${w.target}-${at.replace(/[:.]/g, '-')}.log`);
    // DELIVERY_WAKE tells the session's hooks this is the watchdog's wake (resume, continue or fresh);
    // a live session is never started beside, it is handed a message above
    // each wake has its own id: the session it starts records itself under it (lib/roster.js sessionLocator)
    const wakeId = crypto.randomBytes(6).toString('hex');
    // DELIVERY_WAKE_KICK: the supervisor kicks the next run when this wake ends (lib/kick.js)
    // a plain retry after a refused scope is taken only while the role still has no live session
    const stillMissing = () => { const l = require('./lib/one-session.js').liveOf(w.target, { roleDir: s.roleDir, live: liveSessions(bin, env), prefix: manifest && manifest.team ? manifest.team.prefix : null }); return l === null ? null : l.length === 0; };
    const pid = spawn(bin, c.args, { cwd: s.roleDir, env: require('./lib/fresh-session-env.js').freshSessionEnv(require('./lib/fresh-session-env.js').compactEnv(env, manifest && manifest.team), { DELIVERY_ROLE: w.target, DELIVERY_WAKE: c.mode, DELIVERY_WAKE_ID: wakeId, DELIVERY_WAKE_KICK: KICK.dirOf(root), ...HEADLESS_WAIT }), logPath, stillMissing, ...(sdFetch ? { sdFetch } : {}) });
    if (pid === null) {
      // nothing runs: no wake row, and its messages and handoffs stay waiting for the next pass
      lines.push(`Not woken: ${w.target}: its start ran nothing (systemd-run refused the scope; log ${path.relative(root, logPath)}); its messages stay waiting. ${w.lines[0]}`);
      continue;
    }
    // a wake with no row is a run nothing tracks: no hold waits for it, no cap counts it, and a hang has
    // no end. A row that cannot be written stops the wake it would have recorded (hjx.1.6.20.1). That stop
    // is SIGTERM only: with no row, no later pass finishes it with SIGKILL (lib/watchdog.js finishStops).
    try {
      WD.log(root, { type: 'wake', at: spawnStamp(), keys: w.keys, instance: w.target, session: s.session, mode: c.mode, ...(c.why ? { fresh: c.why } : {}), wake_id: wakeId, prompt: w.prompt, pid, log: path.relative(root, logPath) });
    } catch (err) {
      try { stopWake(pid); } catch (e) { /* gone */ }
      lines.push(`Not woken: ${w.target}: its wake (pid ${pid}) started, but its row could not be written (${String(err.message).split('\n')[0]}), so it was stopped; the next run tries again. ${w.lines[0]}`);
      continue;
    }
    // the messages and handoffs it carries are handed over: the next run does not wake for them again
    for (const d of w.delivers || []) require('./lib/inbox.js').markDelivered(root, d.to, d.upTo);
    // a handoffs file another writer holds: the wake stands, the row is handed over at the next pass
    // (its wake then waits the message gap), and the other wakes of this pass still run
    let kept = '';
    if (w.handoffs && w.handoffs.length) { try { require('./lib/handoff.js').markDelivered(root, w.handoffs, at); } catch (err) { kept = ` (its handoff stays open until the next pass: ${String(err.message).split('\n')[0]})`; } }
    lines.push(`Woke ${w.target} (${c.mode}${s.session ? ` of ${s.session}` : ''}): ${w.lines.join(' ')}${kept}`);
  }
  for (const h of p.held) lines.push(`Alarm only: ${h.target}: ${h.reason}. ${h.lines[0]}`);
  const logged = new Set(rows.filter((r) => r.type === 'scheduled').map((r) => r.key));
  for (const s of p.waiting) {
    lines.push(`Scheduled: ${s.target} at ${WD.clock(Date.parse(s.wakeAt))}. ${s.line}`);
    if (!dryRun && s.kind === 'limit' && !logged.has(s.key)) WD.log(root, { type: 'scheduled', at, key: s.key, instance: s.target, due: s.wakeAt });
  }
  if (!dryRun) pruneWakeLogs(root);
  return lines.length ? lines : ['Nothing to wake.'];
}

// One run at a time: a second run while one holds the lock does nothing (a lock older than 20 min is stale).
// A run started by a kick (lib/kick.js) waits up to waitMs for the lock instead: it leaves its kicks
// when it gives up, and the scheduler, which starts a run while kicks wait, would start it again at once.
function withRunLock(root, fn, { waitMs = 0 } = {}) {
  WD.ensureDir(root);
  const lock = path.join(root, WD.REL, 'run.lock');
  const until = Date.now() + waitMs;
  let fd = null;
  while (fd === null) {
    try { fd = fs.openSync(lock, 'wx'); } catch (err) {
      let age = 0;
      try { age = Date.now() - fs.statSync(lock).mtimeMs; } catch (e) { age = Infinity; }
      if (age >= RUN_LOCK_STALE_MS) { try { fs.unlinkSync(lock); } catch (e) { if (e.code !== 'ENOENT') return null; } continue; }
      if (Date.now() >= until) return null;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
  try { fs.writeSync(fd, String(process.pid)); return fn(); } finally { try { fs.closeSync(fd); fs.unlinkSync(lock); } catch (e) { /* gone */ } }
}

// ---- the host job ----
// cron runs on clock minutes, so only an interval that divides the hour keeps its cadence there (Copilot 471)
function everySeconds(s, { cron = false } = {}) {
  const m = /^(\d+)(m|h)$/.exec(String(s || '15m'));
  if (!m) return { error: '--every takes minutes or hours, as 15m or 1h' };
  const sec = Number(m[1]) * (m[2] === 'h' ? 3600 : 60);
  if (sec < 300 || sec > 3600) return { error: '--every must be between 5m and 1h (15m is the default)' };
  if (cron && 3600 % sec) return { error: `cron runs on clock minutes, so --every must divide the hour (5m, 10m, 12m, 15m, 20m, 30m or 1h), not ${s}` };
  return { sec };
}

const tagOf = (root) => crypto.createHash('sha256').update(root).digest('hex').slice(0, 8);
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// systemd: each word in double quotes with \\ and " escaped, and % doubled (its specifier sign), so a
// path with spaces stays one argument (Copilot 984)
const sdPct = (a) => String(a).replace(/%/g, '%%');
const sdq = (a) => `"${sdPct(a).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const sq = (a) => `'${String(a).replace(/'/g, "'\\''")}'`;
// the installing shell's PATH, then the usual places for node, bd and claude: nothing versioned is pinned
function jobPath(env, home) {
  const parts = [...String(env.PATH || '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', path.join(home, '.local', 'bin')].filter(Boolean);
  return [...new Set(parts)].join(path.delimiter);
}

// The job runs this shim, which finds the plugin at run time: a checkout stays where it is; a plugin
// installed by Claude Code is looked up in installed_plugins.json, so an update is picked up. Of the
// installs listed there, one local to the job's project wins, then the user's own, then the newest:
// an older install local to one role directory is never the job's (it ran 0.43.0 after 0.43.3 shipped).
function shimBody(root, pluginRoot, configDir) {
  return `#!/usr/bin/env node
// written by watchdog.js install for ${root}; finds the delivery plugin each run, then runs watchdog.js run
const fs = require('fs');
const os = require('os');
const path = require('path');
const PROJECT = ${JSON.stringify(root)};
const AT_INSTALL = ${JSON.stringify(pluginRoot)};
// the Claude configuration the installing shell used: the plugin lookup and every wake use it too
const AT_CONFIG = ${JSON.stringify(configDir || null)};
if (AT_CONFIG && !process.env.CLAUDE_CONFIG_DIR) process.env.CLAUDE_CONFIG_DIR = AT_CONFIG;
// the ranking the script launcher uses too, copied from lib/launcher.js's source so the two cannot drift
${LAUNCHER.RESOLVER}
const pluginRoot = () => resolveInstalledRoot({ project: PROJECT, atInstall: AT_INSTALL, configDir: process.env.CLAUDE_CONFIG_DIR });
const root = pluginRoot();
if (!root) { console.error(new Date().toISOString() + ' watchdog job: the delivery plugin was not found; install it, then run watchdog.js install --apply again'); process.exit(1); }
const log = path.join(PROJECT, '.delivery', 'watchdog', 'job.log');
try { if (fs.statSync(log).size > ${WD.LOG_MAX_BYTES}) fs.renameSync(log, log + '.1'); } catch (err) { /* no log yet */ }
const r = require('child_process').spawnSync(process.execPath, [path.join(root, 'scripts', 'watchdog.js'), 'run', '--project', PROJECT], { stdio: 'inherit' });
process.exit(r.status === null ? 1 : r.status);
`;
}

// The job's own file, with the text this version writes and the paths it was installed with; no job, or a file that is not
// the plugin's own text, is left alone. Never throws: a problem string or null.
function refreshShim(root) {
  const P = require('./lib/migrate-proof.js');
  const file = path.join(root, WD.REL, 'job.js');
  try {
    const old = fs.readFileSync(file, 'utf8');
    const was = (name) => JSON.parse(new RegExp(`^const ${name} = (.*);$`, 'm').exec(old)[1]);
    if (!/^const AT_CONFIG = /m.test(old)) return "the watchdog's job file is left as it is: its text is not the plugin's";
    const body = shimBody(was('PROJECT'), was('AT_INSTALL'), was('AT_CONFIG'));
    if (old === body) return null;
    const why = P.linkProblem(file) || P.bodyProblem(old, { kind: 'shim', root, current: body });
    if (why) return `the watchdog's job file is left as it is: ${why}`;
    fs.writeFileSync(`${file}.tmp`, body, { mode: 0o755 });
    fs.renameSync(`${file}.tmp`, file);
    return null;
  } catch (err) { return err.code === 'ENOENT' ? null : `the watchdog's job file could not be brought up to date (${String(err.message).split('\n')[0]})`; }
}

// systemd: the path unit that starts the job's service as soon as a kick waits (lib/kick.js), so a
// handoff or a message wakes its role within the minute, not at the next timer pass (hjx.1.3).
// DirectoryNotEmpty is level-triggered: a kick dropped during a run starts the service again after it.
function kickWatchUnit(root, home) {
  const name = `delivery-watchdog-${tagOf(root)}`;
  return {
    file: path.join(home, '.config', 'systemd', 'user', `${name}.path`),
    body: `[Unit]\nDescription=delivery watchdog: a run at once on a handoff or a message for ${sdPct(root)}\n\n[Path]\nDirectoryNotEmpty=${sdPct(KICK.dirOf(root))}\nMakeDirectory=yes\nUnit=${name}.service\n\n[Install]\nWantedBy=paths.target\n`,
    commands: [['systemctl', ['--user', 'enable', '--now', `${name}.path`]]],
  };
}

// A systemd job installed before the kick watch existed gets its path unit from the job's own run, so
// the update reaches a running team with no reinstall (a role session other than the Chief of Staff's and the host manager's may not install). Only the
// job this project recorded at this home; null when there is nothing to do.
function ensureKickWatch(root, { home, exec } = {}) {
  const j = WD.installedJob(root);
  if (!j || j.kind !== 'systemd') return null;
  const w = kickWatchUnit(root, home);
  if (j.file !== w.file.replace(/\.path$/, '.timer')) return null;
  try { if (fs.readFileSync(w.file, 'utf8') === w.body) return null; } catch (err) { /* not written yet */ }
  try {
    fs.mkdirSync(path.dirname(w.file), { recursive: true });
    fs.writeFileSync(w.file, w.body);
    const run = runner(exec);
    run('systemctl', ['--user', 'daemon-reload']);
    for (const [cmd, args] of w.commands) run(cmd, args);
    return `kick watch: installed ${w.file}; a handoff or a message now starts a run at once`;
  } catch (err) { return `kick watch: not installed (${String(err.message).split('\n')[0]}); handoffs wait for the next pass`; }
}

// the role sessions of the project's team on this host, 0 when team.json cannot be read
function teamSessionsHere(root, env) {
  let team = null;
  try { team = JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'team', 'team.json'), 'utf8')); } catch (err) { team = null; }
  return require('./lib/service-limits.js').sessionsOn(team, require('./lib/team-revive.js').hostOf(env));
}

function jobFiles(root, { platform, home, sec, env, has }) {
  const tag = tagOf(root);
  const logPath = path.join(root, WD.REL, 'job.log');
  const shim = path.join(root, WD.REL, 'job.js');
  const argv = ['/usr/bin/env', 'node', shim];
  const PATH = jobPath(env, home);
  const config = env.CLAUDE_CONFIG_DIR || null;
  // a handoff or a message drops a kick here (lib/kick.js); the job runs as soon as one waits
  const kicks = KICK.dirOf(root);
  const base = { shim, shimBody: shimBody(root, PLUGIN_ROOT, config), kicks };
  if (platform === 'darwin') {
    const label = `com.delivery-plugin.watchdog.${tag}`;
    const file = path.join(home, 'Library', 'LaunchAgents', `${label}.plist`);
    const vars = { PATH, HOME: home, ...(env.DELIVERY_HOST ? { DELIVERY_HOST: env.DELIVERY_HOST } : {}), ...(env.TZ ? { TZ: env.TZ } : {}), ...(config ? { CLAUDE_CONFIG_DIR: config } : {}) };
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key>
  <array>${argv.map((a) => `<string>${xml(a)}</string>`).join('')}</array>
  <key>WorkingDirectory</key><string>${xml(root)}</string>
  <key>StartInterval</key><integer>${sec}</integer>
  <key>RunAtLoad</key><true/>
  <key>QueueDirectories</key>
  <array><string>${xml(kicks)}</string></array>
  <key>EnvironmentVariables</key>
  <dict>${Object.entries(vars).map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`).join('')}</dict>
  <key>StandardOutPath</key><string>${xml(logPath)}</string>
  <key>StandardErrorPath</key><string>${xml(logPath)}</string>
</dict>
</plist>
`;
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
    return { ...base, kind: 'launchd', file, files: [{ file, body }], commands: [['launchctl', ['bootout', `gui/${uid}`, file], true], ['launchctl', ['bootstrap', `gui/${uid}`, file]]],
      removeCommands: [['launchctl', ['bootout', `gui/${uid}`, file], true]] };
  }
  if (has('systemctl')) {
    const name = `delivery-watchdog-${tag}`;
    const dir = path.join(home, '.config', 'systemd', 'user');
    const service = path.join(dir, `${name}.service`);
    const timer = path.join(dir, `${name}.timer`);
    const watch = kickWatchUnit(root, home);
    // KillMode=process: the wake started by the run outlives the oneshot service (Copilot 440). The wakes
    // stay in the service's cgroup, so its TasksMax fits the team on this host (lib/service-limits.js)
    const tasks = require('./lib/service-limits.js').tasksMaxFor(teamSessionsHere(root, env));
    return {
      ...base,
      kind: 'systemd',
      file: timer,
      files: [
        { file: service, body: `[Unit]\nDescription=delivery watchdog for ${sdPct(root)}\n\n[Service]\nType=oneshot\nKillMode=process\nTasksMax=${tasks}\nWorkingDirectory=${sdPct(root)}\nEnvironment=${sdq(`PATH=${PATH}`)}\n${config ? `Environment=${sdq(`CLAUDE_CONFIG_DIR=${config}`)}\n` : ''}ExecStart=${argv[0]} ${argv.slice(1).map(sdq).join(' ')}\nStandardOutput=append:${sdPct(logPath)}\nStandardError=append:${sdPct(logPath)}\n` },
        { file: timer, body: `[Unit]\nDescription=delivery watchdog every ${sec / 60} min for ${root}\n\n[Timer]\nOnBootSec=5min\nOnUnitActiveSec=${sec}s\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n` },
        { file: watch.file, body: watch.body },
      ],
      commands: [['systemctl', ['--user', 'daemon-reload']], ['systemctl', ['--user', 'enable', '--now', `${name}.timer`]], ...watch.commands],
      removeCommands: [['systemctl', ['--user', 'disable', '--now', `${name}.timer`], true], ['systemctl', ['--user', 'disable', '--now', `${name}.path`], true], ['systemctl', ['--user', 'daemon-reload'], true]],
    };
  }
  const marker = `# delivery-watchdog ${tag}`;
  const when = sec === 3600 ? '0 * * * *' : `*/${sec / 60} * * * *`;
  const line = `${when} cd ${sq(root)} && PATH=${sq(PATH)}${config ? ` CLAUDE_CONFIG_DIR=${sq(config)}` : ''} ${argv.map(sq).join(' ')} >> ${sq(logPath)} 2>&1 ${marker}`;
  // cron reads an unescaped % as a newline: every one in the command is escaped (\%), which cron removes
  return { ...base, kind: 'cron', file: null, cron: { line: line.replace(/%/g, '\\%'), marker }, files: [], commands: [], removeCommands: [] };
}

// The current crontab: '' only when there is none (or no crontab command at all); any other failure is
// an error, so the table is never replaced by our line alone (Copilot 829).
function readCrontab(run) {
  try { return { text: run('crontab', ['-l']) || '' }; } catch (err) {
    const why = `${err && err.stderr ? err.stderr : ''} ${err && err.message ? err.message : ''}`;
    if (/no crontab for/i.test(why) || (err && err.code === 'ENOENT')) return { text: '' };
    return { error: String(err && err.stderr ? err.stderr : err && err.message).trim().split('\n')[0] || 'unknown error' };
  }
}
const runner = (exec) => exec || ((cmd, args, input) => require('child_process').execFileSync(cmd, args, { encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] }));
const whichOf = (has) => has || ((cmd) => { try { require('child_process').execFileSync('which', [cmd], { stdio: 'ignore' }); return true; } catch (err) { return false; } });

// a host with no scheduler at all (Claude Code's cloud container: no systemd user session, no crontab)
// cannot run the job: said plainly, with the way out, instead of a crontab error (dlv-4oj)
const NO_SCHEDULER = 'this host has no scheduler (no systemctl, no crontab), so the watchdog cannot run on its own here: a stopped role is woken only while someone keeps a loop alive. Run the team on an always-on host (one with systemd, launchd or cron), or run `watchdog.js run --project <root>` yourself when work is due.';

// Lingering, for a systemd user job: with it off the user's units run only while that user is logged in, and
// not from boot. The fact is read here (loginctl show-user) and said as a fact; no command is handed to the
// reader. With --apply a lingering that is off is turned on for the account that runs this: loginctl
// enable-linger for one's own user is `org.freedesktop.login1.set-self-linger`, which systemd's own policy
// allows without a password (read on systemd 259: allow_any yes); --no-ask-password makes a host whose
// administrator changed that refuse at once, never prompt. Refused, it is the owner's step, said once with the
// exact command. -> [line]. user: the account's own name, never a variable of the command.
function lingerLines(run, { apply, user = (() => { try { return os.userInfo().username; } catch (err) { return ''; } })() } = {}) {
  const who = user || 'this user';
  const read = () => { try { return /^Linger=yes$/m.test(String(run('loginctl', ['show-user', user, '--property=Linger']))) ? 'on' : 'off'; } catch (err) { return { unreadable: String((err && (err.stderr || err.message)) || err).trim().split('\n')[0].slice(0, 160) }; } };
  const ON = `the job also runs while ${who} is not logged in, and from boot`;
  const OFF = `the job runs only while ${who} is logged in, and not from boot`;
  const was = user ? read() : { unreadable: 'the account name cannot be read' };
  if (was === 'on') return [`Lingering is on for ${who}: ${ON}. Nothing to do.`];
  if (was.unreadable) return [`Whether lingering is on for ${who} could not be read (${was.unreadable}). If it is off, ${OFF}.${apply ? ' It was not changed.' : ''}`];
  if (!apply) return [`Lingering is off for ${who}: ${OFF}. install --apply turns it on for ${who}, which needs no administrator rights on a standard systemd.`];
  let why = null;
  try { run('loginctl', ['--no-ask-password', 'enable-linger', user]); } catch (err) { why = String((err && (err.stderr || err.message)) || err).trim().split('\n')[0].slice(0, 160); }
  if (read() === 'on') return [`Lingering was off for ${who} and is now on (loginctl enable-linger ${user}, done here): ${ON}.`];
  return [`Lingering is off for ${who}, and this machine did not let it be turned on here${why ? ` (${why})` : ''}: ${OFF}. Only the owner can take this step: it goes in the owner queue once, with exactly this command for a terminal on this machine: loginctl enable-linger ${user}`];
}

function install(root, o, { platform = process.platform, home = os.homedir(), env = process.env, exec, has, live, sdFetch, user } = {}) {
  const which = whichOf(has);
  const cron = platform !== 'darwin' && !which('systemctl');
  if (cron && !which('crontab')) return { code: 1, out: `watchdog.js: ${NO_SCHEDULER}` };
  const e = everySeconds(o.every, { cron });
  if (e.error) return { code: 2, out: `watchdog.js: ${e.error}\n${USAGE}` };
  const run = runner(exec);
  const j = jobFiles(root, { platform, home, sec: e.sec, env, has: which });
  const lines = [];
  const head = `The ${j.kind} job runs \`watchdog.js run --project ${root}\` every ${e.sec / 60} min on this host, through ${j.shim}, which finds the plugin each run: it checks for stalls and wakes the role session each one names. ${j.kind === 'cron' ? 'cron cannot watch a directory, so a handoff or a message waits for the next pass' : `It also runs at once when a handoff or a message drops a kick in ${j.kicks}`}. Its log: ${path.join(root, WD.REL, 'job.log')}.`;
  const removal = `To remove it: node ${path.join(PLUGIN_ROOT, 'scripts', 'watchdog.js')} uninstall --project ${root}`;
  if (!o.apply) {
    lines.push(`Dry run. ${head}`, `Would write ${j.shim} (the shim).`);
    for (const f of j.files) lines.push(`Would write ${f.file}:`, f.body.trimEnd());
    if (j.cron) lines.push('Would add this line to your crontab:', j.cron.line);
    for (const [cmd, args] of j.commands) lines.push(`Would run: ${cmd} ${args.join(' ')}`);
    if (j.kind === 'systemd') lines.push(...lingerLines(run, { apply: false, ...(user ? { user } : {}) }));
    lines.push(`Nothing was written. To install it: watchdog.js install --apply${o.every ? ` --every ${o.every}` : ''}`, removal);
    return { code: 0, out: lines.join('\n') };
  }
  try {
    WD.ensureDir(root);
    // launchd watches only a directory that exists
    fs.mkdirSync(j.kicks, { recursive: true });
    fs.writeFileSync(j.shim, j.shimBody, { mode: 0o755 });
    for (const f of j.files) { fs.mkdirSync(path.dirname(f.file), { recursive: true }); fs.writeFileSync(f.file, f.body); lines.push(`Wrote ${f.file}`); }
    if (j.cron) {
      const r = readCrontab(run);
      if (r.error) throw new Error(`the crontab could not be read (${r.error}); nothing was changed`);
      const cur = r.text;
      const kept = cur.split('\n').filter((l) => l.trim() && !l.includes(j.cron.marker));
      run('crontab', ['-'], `${[...kept, j.cron.line].join('\n')}\n`);
      lines.push('Added the watchdog line to your crontab.');
    }
    for (const [cmd, args, mayFail] of j.commands) {
      try { run(cmd, args); lines.push(`Ran: ${cmd} ${args.join(' ')}`); } catch (err) { if (!mayFail) throw err; }
    }
    fs.writeFileSync(WD.installedFile(root), `${JSON.stringify({ kind: j.kind, file: j.file, every_s: e.sec, at: new Date().toISOString() })}\n`);
    // the job's units are the plugin's: registered with the owner's service directory (lib/service-directory.js)
    if (j.kind === 'systemd') lines.push(...require('./host-manager.js').registerUnits(j.files.map((f) => path.basename(f.file)), sdFetch, { env, home }));
  } catch (err) { return { code: 1, out: `${lines.join('\n')}\nwatchdog.js: the job was not installed (${String(err.message).split('\n')[0]})\n${removal}`.trim() }; }
  lines.push(`Installed. ${head}`);
  if (j.kind === 'systemd') lines.push(...lingerLines(run, { apply: true, ...(user ? { user } : {}) }));
  lines.push(...hostManagerSetup(root, { platform, home, env, exec, has: which, live }));
  lines.push(removal);
  return { code: 0, out: lines.join('\n') };
}

// The host manager arrives with the watchdog's own install, so whoever installs the plugin's host job has
// it with nothing more to do: this project joins the machine's team list, and the host manager's units
// are installed when they are missing (host-manager.js install). A failure is said and never fails the
// watchdog's own install.
function hostManagerSetup(root, { platform, home, env, exec, has, live }) {
  const HM = require('./lib/host-manager.js');
  const out = [];
  try { if (HM.addHostTeam(HM.hostFile(env, home), root, { say: (l) => out.push(`Host manager: ${l}.`) })) out.push(`Added ${root} to ${HM.hostFile(env, home)}, the teams the host manager serves.`); } catch (err) { out.push(`Host manager: ${root} was not added to its team list (${String(err.message).split('\n')[0]}).`); }
  if (platform === 'darwin' || !has('systemctl')) { out.push('Host manager: not installed here: its units need systemd.'); return out; }
  if (fs.existsSync(path.join(HM.unitDir(home), HM.UNIT))) return out;
  const r = require('./host-manager.js').install(root, { onlyMissing: true }, { env, home, exec, has, cwd: root, ...(live !== undefined ? { live } : {}) });
  // the lingering fact is install's own line (lingerLines), said once: the host manager's line on it is not repeated
  out.push(...r.out.split('\n').filter((l) => !/^(?:Lingering is off for |Whether lingering is on for )/.test(l)).map((l) => `Host manager: ${l.replace(/^host-manager\.js: /, '')}`));
  return out;
}

// Each pass looks at the host manager's own unit and starts it when it is installed and down: the host
// manager restarts the host jobs, and the host jobs restart the host manager. One row in revive.ndjson
// per start. null when there is nothing to do.
// Before that, a unit that is missing is installed when this team's manifest has a host-manager instance
// on this host whose role directory is prepared: Staffing prepares it from a role session, which may not
// install units, and this run is the host job's, outside any role session. The install is host-manager.js
// install itself (its files, its reload, enable and start, its refusal in a role session), with one row
// in revive.ndjson. Only the unit files that are missing are written (onlyMissing): an installed unit,
// the tick's service and timer included, is never rewritten. When the last install row carries an
// error (an enable that failed after the files were written), the next run repeats the install, which
// then writes nothing that exists and runs the reload and enables again, until a run records no error.
function ensureHostManager(root, { home, exec, now, env = process.env, has, hostname, live, writeFile, sdFetch }) {
  const HM = require('./lib/host-manager.js');
  const R = require('./lib/team-revive.js');
  const lines = [];
  const missing = !fs.existsSync(path.join(HM.unitDir(home), HM.UNIT));
  const lastRow = () => R.ledger(root).filter((x) => x.type === 'host-manager-install').pop() || null;
  const prior = missing ? null : lastRow();
  if (missing || (prior && prior.error)) {
    const HMS = require('./host-manager.js');
    const target = HMS.installTarget(root, {}, { env, hostname });
    const retry = !missing;
    // a team.json that cannot be read is said; no host manager here, or one not prepared, is left alone.
    // On a retry the unit file is already there, so a blocked install does not end the run: a stopped
    // host manager is still started below (otherwise it would stay down until the target came back).
    const reason = target.unreadable ? null : target.why ? target.why.replace(/^host-manager\.js: /, '') : !whichOf(has)('systemctl') ? 'this host has no systemctl' : null;
    const blocked = target.unreadable ? `host manager: its units were not installed (${target.why.replace(/^host-manager\.js: /, '')})`
      : reason !== null ? (retry ? `host manager: install not repeated (${reason})` : '') : null;
    if (blocked !== null && !retry) return blocked || null;
    if (blocked) lines.push(blocked);
    if (blocked === null) {
      const r = HMS.install(root, { onlyMissing: true }, { env, home, exec, has, hostname, cwd: root, ...(writeFile ? { writeFile } : {}), ...(live !== undefined ? { live } : {}), ...(sdFetch ? { sdFetch } : {}) });
      const last = r.out.split('\n').pop().replace(/^host-manager\.js: /, '');
      // refused before it began (a role session): said, no row; the next run tries again
      if (!r.attempted) return `host manager: its units were not installed (${last})`;
      // from the first write on an attempt is a row, a failed write included. A retry that fails the
      // way the last row did adds none: an enable that keeps failing is tried each run (a watchdog pass,
      // every 15 minutes) but is one row until its error changes or it succeeds.
      const sameAsLast = retry && r.code && prior.error === last;
      if (!sameAsLast) R.record(root, { type: 'host-manager-install', at: now || new Date().toISOString(), instance: target.hm.instance, wrote: r.wrote, ...(retry ? { retry: true } : {}), ...(r.code ? { error: last } : {}) });
      if (r.code) lines.push(r.wrote.length ? `host manager: its units were written (${r.wrote.join(', ')}) but the install did not finish (${last})` : `host manager: its units were not installed (${last})`);
      else lines.push(retry && !r.wrote.length ? 'host manager: enabled its units again (the last install did not finish)' : `host manager: installed its units (${r.wrote.join(', ')})`);
      if (!fs.existsSync(path.join(HM.unitDir(home), HM.UNIT))) return lines.join('\n');
    }
  }
  const started = startHostManager(root, { home, exec, now, env, live, sdFetch });
  if (started) lines.push(started);
  return lines.length ? lines.join('\n') : null;
}
function startHostManager(root, { home, exec, now, env = process.env, live, sdFetch }) {
  const HM = require('./lib/host-manager.js');
  const run = runner(exec);
  let state = '';
  try { state = String(run('systemctl', ['--user', 'is-active', HM.UNIT])).trim(); } catch (err) {
    // is-active exits non-zero for every state but active, with the state on stdout
    if (err && err.code === 'ENOENT') return 'host manager: its state could not be read (no systemctl)';
    state = String((err && err.stdout) || '').trim() || 'unknown';
  }
  if (state === 'active' || state === 'activating' || state === 'reloading') return null;
  // A host-manager session already live (hand-started, or one its unit lost track of) is never given a
  // second: the unit is neither reset nor started, and no row is written. Started beside it, the unit
  // would exit at once (run-session, exit 3), and every separate run would start it again (rv-198).
  // A session list that cannot be read starts nothing either.
  const lv = require('./host-manager.js').liveHostManager(root, { env, home, live });
  if (lv.unreadable) return `host manager: ${HM.UNIT} is ${state}; the open sessions could not be listed, so it is not started now (a second host manager could start beside a live one)`;
  if (lv.sessions.length) return `host manager: ${HM.UNIT} is ${state}, and the host manager already runs as ${require('./lib/one-session.js').described(lv.sessions)}; not started beside it`;
  // the unit's entry in the service directory is read before the start (dec-chief-of-staff-000485): it is
  // down, so with the directory unreachable it still starts, with a row and a warning
  const SD = require('./lib/service-directory.js');
  const g = SD.beforeChange(HM.UNIT, { action: 'start', running: false, fetch: sdFetch, onUnreachable: SD.unreachableRecorder(root, { now }) });
  if (!g.ok) return `host manager: ${HM.UNIT} is ${state} and is not started: ${g.why}`;
  let error = null;
  // a unit that hit its start limit (host-manager.js install bounds its restarts) stays failed until its
  // failed state is reset: this pass, every 15 minutes, is how often it is tried again
  const reset = state === 'failed';
  if (reset) { try { run('systemctl', ['--user', 'reset-failed', HM.UNIT]); } catch (err) { /* the start below says whether it took */ } }
  try { run('systemctl', ['--user', 'start', HM.UNIT]); } catch (err) { error = String((err && (err.stderr || err.message)) || err).trim().split('\n')[0].slice(0, 200); }
  require('./lib/team-revive.js').record(root, { type: 'host-manager-start', at: now || new Date().toISOString(), unit: HM.UNIT, was: state, ...(reset ? { reset: true } : {}), ...(error ? { error } : {}) });
  const how = reset ? 'reset its failed state and started it' : 'started it';
  return error ? `host manager: ${HM.UNIT} was ${state} and did not start (${error})` : `host manager: ${HM.UNIT} was ${state}; ${how}`;
}

// The front door (lib/front-door.js, team-runtime-28), once the owner installed it, is kept up as the host
// manager is: a unit down or failed (its restarts are bounded) is started again, after its entry in the
// service directory is read. It is never installed here: that is the owner's typed yes (start.js
// --migrate --apply --install front-door). -> a line, or null when there is nothing to say
function ensureFrontDoor(root, { home, exec, now, sdFetch }) {
  const FD = require('./lib/front-door.js');
  if (!fs.existsSync(path.join(require('./lib/host-manager.js').unitDir(home), FD.UNIT))) return null;
  const run = runner(exec);
  let state = '';
  try { state = String(run('systemctl', ['--user', 'is-active', FD.UNIT])).trim(); } catch (err) {
    if (err && err.code === 'ENOENT') return 'front door: its state could not be read (no systemctl)';
    state = String((err && err.stdout) || '').trim() || 'unknown';
  }
  if (state === 'active' || state === 'activating' || state === 'reloading') return null;
  const SD = require('./lib/service-directory.js');
  const g = SD.beforeChange(FD.UNIT, { action: 'start', running: false, fetch: sdFetch, onUnreachable: SD.unreachableRecorder(root, { now }) });
  if (!g.ok) return `front door: ${FD.UNIT} is ${state} and is not started: ${g.why}`;
  const reset = state === 'failed';
  if (reset) { try { run('systemctl', ['--user', 'reset-failed', FD.UNIT]); } catch (err) { /* the start below says whether it took */ } }
  let error = null;
  try { run('systemctl', ['--user', 'start', FD.UNIT]); } catch (err) { error = String((err && (err.stderr || err.message)) || err).trim().split('\n')[0].slice(0, 200); }
  require('./lib/team-revive.js').record(root, { type: 'front-door-start', at: now || new Date().toISOString(), unit: FD.UNIT, was: state, ...(reset ? { reset: true } : {}), ...(error ? { error } : {}) });
  return error ? `front door: ${FD.UNIT} was ${state} and did not start (${error})` : `front door: ${FD.UNIT} was ${state}; ${reset ? 'reset its failed state and started it' : 'started it'}`;
}

// Removes the job this project installed on this host, in every form it may have taken; running it
// again finds nothing and says so.
function uninstall(root, { platform = process.platform, home = os.homedir(), env = process.env, exec, has } = {}) {
  const run = runner(exec);
  const which = whichOf(has);
  const j = jobFiles(root, { platform, home, sec: 900, env, has: which });
  const lines = [];
  for (const f of j.files) {
    if (!fs.existsSync(f.file)) continue;
    if (f === j.files[0]) for (const [cmd, args] of j.removeCommands) { try { run(cmd, args); lines.push(`Ran: ${cmd} ${args.join(' ')}`); } catch (err) { /* already stopped */ } }
    fs.unlinkSync(f.file);
    lines.push(`Removed ${f.file}`);
  }
  if (platform !== 'darwin') {
    const r = readCrontab(run);
    if (r.error) return { code: 1, out: `${lines.length ? `${lines.join('\n')}\n` : ''}watchdog.js: the crontab could not be read (${r.error}); it was left as it is` };
    const cur = r.text;
    const marker = `# delivery-watchdog ${tagOf(root)}`;
    if (cur && cur.includes(marker)) {
      const kept = cur.split('\n').filter((l) => l.trim() && !l.includes(marker));
      run('crontab', ['-'], kept.length ? `${kept.join('\n')}\n` : '');
      lines.push('Removed the watchdog line from your crontab.');
    }
  }
  for (const f of [j.shim, WD.installedFile(root)]) if (fs.existsSync(f)) { fs.unlinkSync(f); lines.push(`Removed ${f}`); }
  return { code: 0, out: lines.length ? `${lines.join('\n')}\nThe watchdog job for ${root} is removed from this host.` : `Nothing to remove: no watchdog job for ${root} on this host.` };
}

const teamHash = (root) => { try { return require('crypto').createHash('sha256').update(fs.readFileSync(path.join(root, require('./lib/manifest.js').TEAM_REL))).digest('hex'); } catch (err) { return null; } };

// Owner rule, 2026-12-21: every team is upgraded when a release is out; mixed versions are never allowed. Each host
// pass reads the whole host's role folders (lib/team-versions.js), sessions included. The upgrade is whole-host, so its
// state is the host's, not the project's (lib/auto-upgrade.js): at most once an hour it looks whether the marketplace
// carries a newer release (it is refreshed); an attempt that needs installs runs at most once an hour and backs off
// 1 h, 2 h, 4 h, up to 24 h after a failed one; one runs at a time on the host (a second pass, of this project or
// another, finds the lock or the stamp and says so in one line); one attempt has a time budget. When only running
// sessions are on an older version, every pass retries their restart alone (no refresh, install or prepare), which
// restarts an idle one and never a busy one, and none while the owner's pause holds. A run of upgrade-teams.js by hand
// is never throttled.
// The hourly look also brings every project on the host up to date (owner rule, 2026-12-23): its shared checkout, and
// the project checkouts of roles with no session open, each a fast-forward of the remote's default branch and nothing
// else (upgrade-teams.js followProjects), under the owner's pause too. A shared checkout that cannot follow and stays
// behind until somebody acts is an open warning of kind `project-behind`, resolved by the look that finds it current; one
// that could not be brought up to date for a reason that usually passes (no network, a held lock) is one after STUCK looks.
// A team.json that changed since the last full upgrade, however it came (this look, a gate's own read, a commit made
// there), is applied by a full upgrade at the same look: that project's folders are prepared again from it, and the
// install of a role it retires is removed; one that waits for an open session is tried again at each look, alone.
// Whatever goes wrong in what is done for one project (its files, its folders' installs, prepare-role) holds that project
// alone: an open warning of kind `project-held` in it, no restart of its sessions, and it does not count as applied, so
// every look tries it again. It is no failed attempt: the others go on and nothing backs off. Only what is the host's own
// (the marketplace, the install record, its team list) fails an attempt (upgrade-teams.js upgrade, `failed`).
// It is the only route that installs a release on the host. What the look says to the team that builds the plugin about
// the release (new changes no record settles; that it is installed) is lib/release-record.js; an install it cannot
// reach is an open warning of kind `install-uncovered`.
// What it did is a row in the job's log (`upgrade`); a failure is an open warning of kind
// `upgrade` (the plan and the owner's brief show open warnings) until a later attempt succeeds. A run inside a test run
// does nothing unless a test hands it fakes. deps (tests): refresh, upgrade, upgradeDeps, read, live, loadedOf, projects, gh, beadOf.
const STUCK = 3;
function autoUpgrade(root, o) {
  const VT = require('./lib/version-target.js');
  const RR = require('./lib/release-record.js');
  const IS = require('./lib/issues.js'); // all read before the install, which may replace this plugin's folder
  const looked = {};
  const lines = upgradePass(root, o, looked);
  const { env, home, deps = {} } = o;
  if (o.own) o.own.failed = looked.faults || [];
  // the version that every folder is on, and has worked on for a day, is kept to go back to
  if (looked.began) { try { lines.push(...VT.passed(looked.began.conf, { snap: looked.snap, failed: looked.failed || o.broke, at: looked.began.at }, { env, home })); } catch (err) { lines.push(`Which version works was not recorded (${String((err && err.message) || err).split('\n')[0].slice(0, 160)}).`); } }
  if (!looked.roots) return lines;
  // after the installs, with the host's upgrade lock given back: nothing waits for it
  let said;
  try {
    said = RR.tellOutside({ config: looked.config, env, home, roots: looked.roots(), file: path.join(require('./lib/host-manager.js').stateDir(env, home), 'outside-changes.json'), now: looked.at, ...(deps.gh ? { exec: deps.gh } : {}), ...(deps.clock ? { clock: deps.clock } : {}) });
    if (said.length) require('./lib/watchdog.js').log(root, { type: 'upgrade', result: 'compared', at: looked.at, lines: said.slice(0, 40) });
  } catch (err) { said = [`New changes on main were not compared with the review record (${String((err && err.message) || err).split('\n')[0].slice(0, 160)}); the next look tries again.`]; }
  // the open issues of each product whose owner switched reading on (lib/issues.js)
  try {
    const got = IS.look({ roots: looked.roots(), stateFile: path.join(require('./lib/host-manager.js').stateDir(env, home), 'issues-told.json'), now: looked.at, ...(deps.gh ? { exec: deps.gh } : {}), ...(deps.clock ? { clock: deps.clock } : {}) });
    if (got.length) require('./lib/watchdog.js').log(root, { type: 'upgrade', result: 'issues', at: looked.at, lines: got.slice(0, 40) });
    said = [...said, ...got];
  } catch (err) { said = [...said, `Open issues were not read (${String((err && err.message) || err).split('\n')[0].slice(0, 160)}); the next look tries again.`]; }
  return [...lines, ...said];
}
// looked: filled in when this pass made the hourly look (at, config, roots())
function upgradePass(root, { env, home, now, dryRun, deps = {} }, looked) {
  const injected = Boolean(deps.upgrade || deps.upgradeDeps || deps.refresh || deps.read);
  if (dryRun || (!injected && require('./lib/service-directory.js').isTestRun(env))) return [];
  const TV = require('./lib/team-versions.js');
  const R = require('./lib/team-revive.js');
  const AU = require('./lib/auto-upgrade.js');
  const W = require('./lib/warnings.js');
  const at = now || new Date().toISOString();
  const conf = R.configDirOf(env, home);
  const lines = [];
  const held = require('./lib/version-target.js').readTarget(env, home);
  const target = held && held.commit ? held : null;
  if (held && !target) lines.push(`Upgrade: ${held.bad || held.ignored}.`);
  // the retry delay is not for a version the owner went back to
  const due = (st) => Boolean(target) || AU.due(st.nextAt, at);
  let lock = null;
  try {
    let state = AU.read(env, home, at);
    const t = TV.productRoots({ own: root, all: true, hostManager: true, deps: { env, home } });
    const live = deps.live !== undefined ? deps.live : liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env);
    const loadedOf = deps.loadedOf || TV.loadedVersion(conf, { loadedInstalled: R.loadedInstalled, env, home });
    const readHost = () => { looked.snap = null; looked.snap = (deps.read || TV.snapshot)({ roots: t.roots, config: conf, env, home, live, loadedOf }); return looked.snap; };
    looked.began = { at, conf };
    let snap;
    // a read that fails must not keep the look from bringing in what repairs it
    try { snap = readHost(); } catch (err) { snap = { ok: false }; }
    const lookDue = AU.due(state.lookedAt && AU.plus(state.lookedAt, AU.HOUR), at);
    // the shared checkouts of the host: the team lists' and every one the install record leads to, as the read has them
    const rootsOf = () => (snap.products ? snap.products.map((p) => p.root) : t.roots).map((r) => path.resolve(r));
    // one open warning of a kind in a project's own ledger, or none (no detail): whichever project's pass makes the look
    const tell = (r, kind, rule, detail) => {
      try {
        W.resolve(r, { bead: null, kinds: [kind], still: detail ? [detail] : [], by: 'watchdog', instance: W.JOB, reason: 'a later look no longer finds this', now: at });
        if (detail) W.record(r, { kind, rule, detail, raisedBy: 'watchdog', instance: W.JOB, now: at });
      } catch (err) { lines.push(`${path.basename(r)}: its warning could not be written (${String((err && err.message) || err).slice(0, 160)})`); }
    };
    const tellUpgrade = (detail) => tell(root, 'upgrade', 'mixed versions are never allowed', detail);
    // the projects whose team.json is not the one the last full upgrade applied
    let teams = {};
    const changedTeams = () => {
      teams = Object.fromEntries(rootsOf().map((r) => [r, teamHash(r)]).filter(([, h]) => h));
      return Object.keys(teams).filter((r) => teams[r] !== (state.teams || {})[r]);
    };
    let changed = changedTeams();
    if (snap.ok && !lookDue && !changed.length) return lines;
    // deps.paused (tests): the owner's pause as read
    const paused = deps.paused !== undefined ? deps.paused : (() => { try { return Boolean(require('./lib/goal.js').activePause(root, { warn: false }).paused); } catch (err) { return true; } })();
    // sessions only: the retry is a restart pass, cheap, not subject to the hour
    // under the owner's pause a session already running and idle on an older version is still restarted through the
    // plugin's own unit (lib/team-revive.js assess): that starts no work; no other session is restarted or started
    if (!snap.ok && snap.restartOnly && !lookDue && !(changed.length && due(state))) {
      const l = AU.take(env, home, { now: at });
      if (l.held) return [`Upgrade: ${l.held}; not restarted here.`];
      lock = l;
      return runUpgrade({ restartOnly: true });
    }
    if (held && held.bad && !lookDue) return lines;
    const l = AU.take(env, home, { now: at });
    if (l.held) return [`Upgrade: ${l.held}; nothing done here.`];
    lock = l;
    state = AU.read(env, home, at); // another pass may have stamped while the lock was taken
    if (AU.due(state.lookedAt && AU.plus(state.lookedAt, AU.HOUR), at)) {
      state = { ...state, lookedAt: at };
      Object.assign(looked, { at, config: conf, roots: rootsOf });
      AU.write(env, home, state);
      const fp = (deps.projects || require('./upgrade-teams.js').followProjects)(rootsOf(), { env, now: at, live: () => (deps.live !== undefined ? deps.live : liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env)) });
      lines.push(...fp.lines);
      if (fp.lines.length) WD.log(root, { type: 'upgrade', result: 'projects', at, lines: fp.lines.slice(0, 40) });
      const stuck = {};
      for (const p of fp.projects) {
        if (p.passing) { stuck[p.root] = ((state.stuck || {})[p.root] || 0) + 1; if (stuck[p.root] < STUCK) continue; }
        tell(p.root, 'project-behind', 'every project folder follows its main branch by itself', p.behind);
      }
      state = { ...state, stuck };
      AU.write(env, home, state);
      // a refresh would put the marketplace's copy back on the newest
      const still = Boolean(held && !held.ignored);
      // what the newest is while the machine is held, for the line that says so and the question to the owner
      if (target) { try { require('./lib/version-target.js').newest(conf, { env, home }); } catch (err) { lines.push(`Upgrade: the newest version could not be read (${String((err && err.message) || err).split('\n')[0].slice(0, 160)}); the machine stays on ${target.version}.`); } }
      const rf = still ? { ok: true } : (deps.refresh || require('./plugin-local.js').refreshMarketplace)({ env });
      WD.log(root, { type: 'upgrade', result: 'looked', at, refreshed: Boolean(rf.ok && !still), ...(rf.ok ? {} : { why: rf.why }) });
      if (!rf.ok) { lines.push(`Upgrade: the marketplace was not refreshed (${rf.why}); a new release is not looked for until it is.`); return lines; }
      if (held && held.bad) return lines;
      snap = readHost();
      for (const r of rootsOf()) tell(r, 'install-refused'); // raised by a job that no longer installs, so nothing else ends it
      // one warning for the host, kept in the project whose ledger has it, whichever project's pass makes the look
      const has = (r) => { try { return W.list(r).some((w) => w.kind === 'install-uncovered' && !w.acked_by); } catch (err) { return false; } };
      const keeps = rootsOf().find(has) || path.resolve(root);
      for (const r of new Set([keeps, ...rootsOf()])) tell(r, 'install-uncovered', 'mixed versions are never allowed', r === keeps ? (snap.uncovered || []).join('; ') : null);
      if (snap.released) tellInstalled(snap);
    }
    changed = changedTeams();
    if ((changed.length || state.pending) && due(state)) return runUpgrade({ followed: true });
    if (snap.ok && changed.length) return [...lines, `Upgrade: the changed team.json of ${changed.map((r) => path.basename(r)).join(', ')} is taken up at the next attempt, after ${state.nextAt}.`];
    if (snap.ok) { holds([]); tellUpgrade(); return lines; }
    if (snap.restartOnly) return runUpgrade({ restartOnly: true });
    // installs are needed: once an hour, and after a failed attempt later and later
    // meanwhile the sessions of the projects that are on the release do not wait
    if (!due(state) && snap.sessionsWait) runUpgrade({ restartOnly: true, keepWarning: true });
    if (!due(state)) return [...lines, `Upgrade: the teams are not on one version; the next automatic attempt is after ${state.nextAt}${state.failures ? ` (${state.failures} earlier attempt${state.failures === 1 ? '' : 's'} failed)` : ''}.`];
    return runUpgrade({ followed: true });

    // a look and a full upgrade both ask, so an install by hand or a message that failed is told at the next look
    function tellInstalled(host) {
      const st = AU.read(env, home, at);
      if (target || !host.released || st.told === host.released) return;
      const on = (host.products || []).filter((p) => { const f = (p.folders || []).filter((x) => !x.retired); return f.length && f.every((x) => x.state === 'current'); }).map((p) => path.resolve(p.root));
      const u = require('./lib/release-record.js').tellInstalled({ config: conf, roots: rootsOf(), released: host.released, told: st.told, now: at, on, ...(deps.beadOf ? { beadOf: deps.beadOf } : {}) });
      lines.push(...u.lines);
      if (u.told !== st.told) { state = { ...state, told: u.told }; AU.write(env, home, { ...st, told: u.told }); }
    }
    // said in each project that its own files or folders hold back, and ended in every other
    function text(f) { return f.folder === f.team ? f.why : `${f.folder}: ${f.why}`; }
    function holds(faults, unreached = []) {
      for (const r of rootsOf().filter((x) => !unreached.includes(x))) {
        const why = faults.filter((f) => f.team === r).map(text);
        tell(r, 'project-held', 'a fault in one project stops that project and no other', why.length ? `this project is held back until this is put right; every look tries again: ${why.join('; ')}` : null);
      }
    }
    function runUpgrade(opts) {
      const budgetMs = deps.budgetMs || AU.BUDGET_MS;
      const r = (deps.upgrade || require('./upgrade-teams.js').upgrade)({ project: null, dryRun: false, budgetMs, unattended: true, changed, held: state.held || [], ...opts }, { env: { ...env, DELIVERY_ROLE: '', DELIVERY_PROJECT_ROOT: '' }, cwd: root, home, who: { root, roleId: null }, config: conf, ...(deps.upgradeDeps || {}) });
      const failed = r.failed || [];
      looked.failed = looked.failed || failed.length > 0;
      looked.faults = [...(looked.faults || []), ...failed.map((f) => `${f.folder}: ${f.why}`)].slice(0, 20);
      const faults = failed.filter((f) => f.team && !f.unreached);
      const unreached = failed.filter((f) => f.unreached).map((f) => f.team);
      const back = new Set([...failed.map((f) => f.team), ...(opts.restartOnly ? state.held || [] : [])].filter(Boolean));
      const others = rootsOf().some((x) => !back.has(x));
      const said = (list) => list.map(text).slice(0, 5).join('; ');
      const result = r.code === 1 && !(failed.length && failed.every((f) => f.team || f.loose)) ? 'failed' : r.code === 3 || (r.waiting || []).length ? 'waiting' : 'upgraded';
      WD.log(root, { type: 'upgrade', result, at, code: r.code, restartOnly: Boolean(opts.restartOnly), failed: failed.map((f) => `${f.folder}: ${f.why}`).slice(0, 20), waiting: (r.waiting || []).length });
      if (!opts.restartOnly) {
        // applied, except where a project is held back: it has none, so every look tries it again. A retired role's
        // install that is left is taken up alone
        const held = new Set(faults.filter((f) => !f.uninstall).map((f) => f.team));
        const applied = Object.fromEntries(Object.entries(teams).filter(([k]) => !held.has(k)));
        for (const k of unreached) delete applied[k];
        // a held project this run did not get to is still held: nothing was put right there
        const still = [...held, ...(state.held || []).filter((k) => unreached.includes(k))];
        AU.write(env, home, { ...AU.afterAttempt(AU.read(env, home, at), { ok: result !== 'failed' || Boolean(target), now: at }), ...(result !== 'failed' ? { held: still, teams: applied, pending: Boolean((r.kept || []).length || faults.some((f) => f.uninstall)) } : {}) });
        // a project this run did not get to keeps what was said of it
        holds(faults, result === 'failed' ? rootsOf().filter((x) => !held.has(x)) : unreached);
        if (result !== 'failed') { let host = {}; try { host = readHost(); } catch (err) { /* the next look asks again */ } tellInstalled(host); }
      }
      lines.push(...(r.remains || []).map((l) => `Upgrade: ${l}.`));
      for (const k of new Set(faults.map((f) => f.team))) lines.push(`Upgrade: the project ${path.basename(k)} is held back: ${said(faults.filter((f) => f.team === k))}`);
      if (result === 'failed') {
        const why = said(failed) || 'see the watchdog log';
        tellUpgrade(`the team upgrade failed: ${why}. The next automatic attempt is ${target ? 'at the next pass' : 'later'}; the Chief of Staff or the host manager runs upgrade-teams.js now, and versions.js lists what differs`);
        lines.push(`Upgrade FAILED (${failed.length} folder${failed.length === 1 ? '' : 's'}): ${why}`);
      } else {
        // a folder of no project (its project is gone, its marker cannot be read) has no ledger of its own
        const loose = [r.hostLikely ? 'the plugin install failed in every project, so the cause is probably this host (its network, the marketplace, claude itself) and no project' : '', said(failed.filter((f) => f.loose || f.unreached))].filter(Boolean).join('; ');
        if (loose) lines.push(`Upgrade: ${loose}`);
        if (!opts.keepWarning) tellUpgrade(loose);
        if (others || !failed.length) lines.push(`Upgrade: ${result === 'upgraded' ? `every role folder${back.size ? ' of the other projects' : ''} is on the release` : `every role folder this run reached is on the release; ${(r.waiting || []).length - (r.kept || []).length} session(s) restart when idle${(r.kept || []).length ? `, and ${r.keptText}` : ''}`}${paused ? ' (paused by the owner: no session was started or woken; only a running idle session on an older version, served by the plugin\'s own unit, was restarted onto the release, which starts no work)' : ''}.`);
      }
      return lines;
    }
  } catch (err) { lines.push(`Upgrade: not checked (${String((err && err.message) || err).split('\n')[0].slice(0, 160)})`); return lines; } finally { if (lock) lock.release(); }
}

// The team's missing role sessions on this host, started on the owner's Remote Control links while
// work is in flight (team-revive.js, dec-chief-of-staff-000279): the job runs it each pass, so a team
// dropped by a network loss comes back with no step from the owner. A run inside the sealed test
// runner, or one carrying the mark of a test run, starts none: a test must never start a real session on the machine it runs on.
// deps (tests): sleep (the settle's wait, the real 60 s one by default), relist, and deps (team-revive's
// own seams: home, spawn, stop, prs, configDir...), so a test settles a unit restart without waiting.
function defaultRevive(root, { team, env, now, dryRun, bd, live, exec, sleep, relist: relistOf, deps = {} }) {
  if (require('./lib/service-directory.js').isTestRun(env)) return [];
  // a stale session is stopped only after a read of the open sessions made just then finds it idle,
  // never on the pass's first read, which may be minutes old by then (lib/team-revive.js staleOf)
  const relist = relistOf || (() => liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env));
  // a host manager on an older plugin is restarted through its own unit, after the same fresh read, and a
  // missing role the plugin's own unit serves is started through it, each after its entry in the service
  // directory is read (team-revive.js unitOps)
  const TR = require('./team-revive.js');
  const ops = TR.unitOps(root, { exec: runner(exec), now, sdFetch: deps.sdFetch });
  // and settled as a spawned start is: a unit down after SETTLE_MS is a failed start, retried next pass
  const held = (require('./lib/auto-upgrade.js').read(env, deps.home || os.homedir()).held || []).includes(path.resolve(root));
  const heldBack = held ? 'the last upgrade held this project back (its open `project-held` warning says why)' : null;
  return TR.revive(root, team, { ...deps, heldBack, start: true, cwd: root, dryRun, env, now, bd, relist, ...ops, unitSettle: TR.unitSettleOf(runner(exec), sleep), ...(live !== undefined ? { live } : {}) }).lines;
}

// The plugin's units in the owner's service directory (dec-chief-of-staff-000485), each pass: a unit file
// the plugin wrote here (the host manager's, a role's, the watchdog's job units), or a role scope now
// active, that has no entry is registered (so one written while the directory was down is registered once
// it is back); one that is active gets a heartbeat, which is what the directory's health reads for it; an
// entry the plugin registered from here (on its local list) whose unit is gone (no file, no active scope)
// is removed. A scope that ended needs nothing: its entry expires with its ttl. A name listed under another
// owner is left as it is, and one the plugin registered whose entry someone removed is not registered
// again (lib/service-directory.js): both are said. One line, or null when there is nothing to say.
// deps: exec (systemctl), sdFetch (the directory's), env.
function directoryPass(root, { home = os.homedir(), exec, sdFetch, env } = {}) {
  const SD = require('./lib/service-directory.js');
  const run = runner(exec);
  const st = { fetch: sdFetch, home, ...(env ? { env } : {}) };
  let files = [];
  try { files = fs.readdirSync(require('./lib/host-manager.js').unitDir(home)).filter(SD.isPluginUnit); } catch (err) { files = []; }
  let scopes = [];
  try { scopes = String(run('systemctl', ['--user', 'list-units', '--type=scope', '--state=active', '--plain', '--no-legend', '--no-pager', 'delivery-role-*']) || '').split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(SD.isPluginUnit); } catch (err) { scopes = []; }
  const units = [...new Set([...files, ...scopes])];
  const l = SD.local({ fetch: sdFetch });
  if (l.unreadable) return units.length ? `service directory: ${units.length} plugin unit${units.length === 1 ? '' : 's'} not registered or refreshed (${l.unreadable}); the next pass that reaches it does` : null;
  const ours = new Map(l.entries.filter((e) => e && e.owner === SD.OWNER).map((e) => [e.name, e]));
  const active = (u) => { let s = ''; try { s = String(run('systemctl', ['--user', 'is-active', u]) || ''); } catch (err) { s = String((err && err.stdout) || ''); } return s.trim().split('\n')[0] === 'active'; };
  const done = { registered: [], refreshed: [], removed: [], withdrawn: [], failed: [] };
  for (const u of units) {
    if (!ours.has(u)) {
      if (l.entries.some((e) => e && e.name === u)) { done.failed.push(`${u} (listed under another owner, left as it is)`); continue; }
      if (SD.removedByOther(u, { ...st, entries: l.entries })) { done.withdrawn.push(u); continue; }
      const g = SD.register(u, { ...st, entries: l.entries });
      (g.ok ? done.registered : done.failed).push(g.ok ? u : `${u} (${g.why})`);
      continue;
    }
    if (!active(u)) continue;
    const h = SD.heartbeat(u, st);
    (h.ok ? done.refreshed : h.removed ? done.withdrawn : done.failed).push(h.ok || h.removed ? u : `${u} (${h.why})`);
  }
  const mine = SD.registeredNames(st);
  for (const name of ours.keys()) {
    if (units.includes(name) || !SD.isPluginUnit(name) || !(name in mine)) continue;
    const r = SD.remove(name, st);
    (r.ok ? done.removed : done.failed).push(r.ok ? name : `${name} (${r.why})`);
  }
  const parts = [['registered', done.registered], ['refreshed', done.refreshed], ['removed', done.removed], ['not registered again, its entry was removed since the plugin registered it (the owner may have taken it out of the plugin\'s hands)', done.withdrawn], ['not updated', done.failed]].filter(([, x]) => x.length).map(([k, x]) => `${k} ${x.join(', ')}`);
  return parts.length ? `service directory: ${parts.join('; ')}` : null;
}

// The project a role session may install or remove the host job for: its own, or a product whose COMMITTED
// team.json (git HEAD, never the working file) names that project as served_by on its chief-of-staff role
// (lib/owner-stop.js servedBy) and that the host knows, or any team on this host's list (the host manager).
// -> { root } | { refused }. cwd resolves a relative --project. env and home are the session's own (main), so the
// host's team list is the one the session reads, not one a command's XDG_CONFIG_HOME names.
const INSTALLERS = ['chief-of-staff', 'host-manager'];
// A product the host knows: on the host manager's team list, or with a team folder (<project>-team beside it)
// whose role directories carry a marker that names it as the project. The team's name is read from the committed
// manifest, as served_by is, and must be a plain name: one holding a path would look for the folder elsewhere.
function knownProduct(target, { env, home, real }) {
  try {
    const HM = require('./lib/host-manager.js');
    if (HM.teamRoots(HM.readHostTeams(HM.hostFile(env, home)).teams, []).some((r) => real(r) === target)) return true;
  } catch (err) { /* the list is unreadable: the folder is looked at */ }
  try {
    const name = require('./lib/owner-stop.js').committedTeam(target).project;
    if (typeof name !== 'string' || !SI.PLAIN_NAME.test(name)) return false;
    const dir = path.join(path.dirname(target), `${name}-team`);
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      try { if (real(JSON.parse(fs.readFileSync(path.join(dir, e.name, '.delivery-role.json'), 'utf8')).project_root) === target) return true; } catch (err) { /* not a role directory */ }
    }
  } catch (err) { /* no committed manifest, no team folder */ }
  return false;
}
// roleId acting for its own project `own`: the project it may install for
function judgeTarget(roleId, own, o, { env, home, cwd }) {
  const real = (p) => { try { return fs.realpathSync(path.resolve(cwd, p)); } catch (err) { return path.resolve(cwd, p); } };
  const target = o.project ? real(o.project) : real(own);
  if (target === real(own)) return { root: target };
  if (roleId === 'host-manager') {
    try {
      const HM = require('./lib/host-manager.js');
      if (HM.teamRoots(HM.readHostTeams(HM.hostFile(env, home)).teams, []).some((r) => real(r) === target)) return { root: target };
    } catch (err) { /* the list is unreadable: judged as the Chief of Staff's below */ }
  }
  const OSTOP = require('./lib/owner-stop.js');
  let served = false;
  for (const mine of [real(own), path.resolve(own)]) {
    try { if (OSTOP.servedBy(target, mine).ok) served = true; } catch (err) { /* unreadable: not served */ }
  }
  if (!served) return { refused: `${target} is neither its project nor a product it serves (its committed team.json must name this project in served_by on its chief-of-staff role)` };
  // served is not yet known: any repository can commit a team.json that names this project. A product is known
  // when the host's team list holds it, or its team folder was prepared for it (the role markers there name it)
  if (!knownProduct(target, { env, home, real })) return { refused: `${target} is neither its project nor a product it serves: it names this project, but it is not a known product (not on this host's team list, and no prepared team folder points at it)` };
  return { root: target };
}
// In a role session (id: lib/session-identity.js, kind role): the role and the project are the session's own,
// whatever the command's environment, directory or --project say.
function installTarget(id, o, { env, home, cwd = process.cwd() }) {
  if (!INSTALLERS.includes(id.roleId)) return { refused: `role ${id.roleId} is neither of them; ask the Chief of Staff to install it` };
  return judgeTarget(id.roleId, id.projectRoot, o, { env, home, cwd });
}
// With no role session above (a shell, the host job, a plain Claude session) nothing is refused unless the
// command's own environment or directory name a role; then the role they name is judged, as it always was. That
// can only refuse: the same command with neither is not judged at all. who: lib/gate-context.js whoAmI.
function installTargetOutside(who, o, { env, home, cwd = process.cwd() }) {
  const M = require('./lib/manifest.js');
  const found = require('./lib/gate-context.js').sessionMarker(cwd, env);
  if (found && found.unreadable) return { refused: `the role marker ${found.unreadable} cannot be read` };
  const mk = found ? found.marker : null;
  const id = mk ? M.canonicalRoleId(mk.role || mk.instance) : who.roleId || env.DELIVERY_ROLE_ID || M.canonicalRoleId(env.DELIVERY_ROLE) || null;
  if (!INSTALLERS.includes(id)) return { refused: `${id ? `role ${id} is` : 'this session is'} neither of them; ask the Chief of Staff to install it` };
  // the marker must also be this session's own: another role's or another team's directory, entered with cd, is not
  if (found && found.disagrees) return { refused: `${found.disagrees}; install and uninstall act for the session's own role only` };
  // the session's own project: its role marker's, else its environment's; never the --project it was asked for
  const own = mk ? mk.project_root : (who.roleDir ? who.root : null) || env.DELIVERY_PROJECT_ROOT || null;
  if (!own) return { refused: 'its own project is not known (no role marker, no DELIVERY_PROJECT_ROOT)' };
  return judgeTarget(id, own, o, { env, home, cwd });
}

// What the command's own environment and directory say when it is not what the session is: said, never used.
function disagreement(id, cwd, env) {
  const real = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };
  const said = [];
  if ((env.DELIVERY_ROLE || '') !== id.instance) said.push(`DELIVERY_ROLE ${env.DELIVERY_ROLE ? `is ${env.DELIVERY_ROLE}` : 'is not set'}`);
  if (!env.DELIVERY_ROLE_DIR || !path.isAbsolute(env.DELIVERY_ROLE_DIR) || real(env.DELIVERY_ROLE_DIR) !== real(id.roleDir)) said.push(`DELIVERY_ROLE_DIR ${env.DELIVERY_ROLE_DIR ? `is ${env.DELIVERY_ROLE_DIR}` : 'is not set'}`);
  const near = SI.markerAt(cwd);
  const nearDir = near ? path.dirname(near.file || near.unreadable) : null;
  if (nearDir && real(nearDir) !== real(id.roleDir)) said.push(`its directory is the role folder ${nearDir}`);
  return said.length ? `Note: in this command, ${said.join(', ')}. The session that runs it is ${id.instance} of ${id.projectRoot}, in ${id.roleDir}, read from the process above it (${id.pid}); that is what counts, and nothing the command says changes it.` : null;
}

// procs (tests): the processes above this command (scripts/testing/fake-procs.js); the real ones when left out.
function main(argv, { cwd = process.cwd(), env = process.env, procs, now, bd, rows, live, spawn, deliver, platform = process.platform, home: givenHome, exec, has, sweep, lockWaitMs, revive, hostUnit, sleep, stopWake, kill: killFn, autoUp, upgradeDeps, user, glass, pulls, reds, storeFor } = {}) {
  let o;
  try { o = parse(argv); } catch (err) { return { code: 2, out: `watchdog.js: ${err.message}\n${USAGE}` }; }
  const [cmd] = o._;
  if (!['check', 'pass', 'wake', 'run', 'install', 'uninstall'].includes(cmd)) return { code: 2, out: USAGE };
  // the session's role and project (lib/gate-context.js whoAmI, from the processes above); where whoAmI refuses (a
  // session above whose role is not clear, or the processes unread while the command names a role), the command
  // reads as from outside here and the checks below, which read the same identity, refuse what it may not do
  const GC = require('./lib/gate-context.js');
  let who;
  try { who = whoAmI({ cwd, env, project: o.project, procs }); } catch (err) { if (err.code !== GC.IDENTITY_REFUSED) throw err; who = GC.outsideWho({ cwd, env, project: o.project }); }
  // check and pass of another project, asked from a role session: --project was dropped and the caller's own project
  // read in its place, so a serving Chief of Staff was told "No stall" of a product it had not read. A product its
  // project serves is read; any other is refused, and so is recording the pass of one
  const realOf = (p) => { try { return fs.realpathSync(p); } catch (err) { return path.resolve(p); } };
  if (who.roleId && o.project && ['check', 'pass'].includes(cmd) && realOf(path.resolve(cwd, o.project)) !== realOf(who.root)) {
    const asked = path.resolve(cwd, o.project);
    const sv = require('./lib/owner-stop.js').servedBy(asked, who.root);
    if (!sv.ok) return { code: 1, out: `watchdog.js: ${asked} is not a product ${who.root} serves: ${sv.why}. Nothing was read.` };
    if (o.record) return { code: 1, out: `watchdog.js: pass --record is the Delivery Manager's of ${asked}; without --record it is read from here.` };
    try { who = { ...who, root: asked, team: require('./lib/manifest.js').loadManifest(asked).team }; } catch (err) { return { code: 1, out: `watchdog.js: the team of ${asked} cannot be read (${String(err.message).split('\n')[0]}).` }; }
  }
  let root = who.root;
  let home = givenHome || os.homedir();
  // the environment the job is written with, and the lines that say when it is not the command's own
  let jobEnv = env;
  const notes = [];
  const withNotes = (r) => (notes.length ? { ...r, out: `${notes.join('\n')}\n${r.out}` } : r);
  const reads = cmd === 'check' || (cmd === 'pass' && !o.record);
  // which session runs this command: read from the processes above it, never from its environment or directory
  const id = reads ? null : SI.identify(procs ? { procs } : {});
  if (cmd === 'pass' && o.record && id.kind === 'unclear') return { code: 1, out: `watchdog.js: pass --record is refused: ${id.why}.` };
  // The record is the manager's: a role session's instance is read from the processes above it, and with none above
  // the role the command's variables name is judged, which can only refuse. Where "outside" is not established (a
  // sandbox any session can make, a session hosted inside a role session's unit) a blank variable would let any
  // role's session record as the manager, so nothing is recorded from there (lib/session-identity.js hidden).
  if (cmd === 'pass' && o.record && SI.hidden(id)) return { code: 1, out: `watchdog.js: pass --record is refused: ${SI.hidden(id)}. The manager's own session records the pass; watchdog.js pass, without --record, reads it from anywhere.` };
  if (!['check', 'pass'].includes(cmd)) {
    const installing = ['install', 'uninstall'].includes(cmd);
    const hostJobs = (why) => ({ code: 1, out: `watchdog.js: ${cmd} is the host job's, run from a shell outside any role directory (${why}); a role session reads the stalls with \`watchdog.js check\` and acts on its own items.` });
    if (id.kind === 'role' || id.kind === 'unclear') {
      // install and uninstall are the Chief of Staff's and the host manager's own, for the project they serve
      // (an owner has no terminal, and a step an agent can run is never handed to him); every other role, and
      // the wake and the run in any role, stay the host job's
      if (!installing) return hostJobs(roleContext(cwd, env, { identity: id }));
      if (id.kind === 'unclear') return { code: 1, out: `watchdog.js: ${cmd} is refused: ${id.why}. From a role session it is the Chief of Staff's and the host manager's, run as a command of that session itself; from outside one, from a shell that no Claude session started.` };
      const said = disagreement(id, cwd, env);
      if (said) notes.push(said);
      // the job's own variables are the session's, never the command's (lib/session-identity.js trustedEnv)
      const t = SI.trustedEnv(id, env);
      notes.push(...t.notes.map((n) => `Note: ${n}`));
      jobEnv = SI.roleEnv(t.env, id);
      if (!givenHome && t.home) home = t.home;
      const tg = installTarget(id, o, { env: jobEnv, home, cwd });
      if (tg.refused) return withNotes({ code: 1, out: `watchdog.js: ${cmd} from a role session is the Chief of Staff's and the host manager's, for their own project and the products they serve (${roleContext(cwd, env, { identity: id })}): ${tg.refused}` });
      root = tg.root;
    } else {
      // no role session is above. What the command's own environment and directory say can then only refuse.
      const said = SI.signs(cwd, env);
      if (said && !installing) return hostJobs(said);
      if (said && id.kind === 'unknown') return { code: 1, out: `watchdog.js: ${cmd} is refused: ${said}, and whether a role session runs this command cannot be read (${id.why}). A role is never taken from a command's environment or directory. What works: run it as a command of the Chief of Staff's or the host manager's own session, outside any sandbox; or from a shell outside every role folder, with no DELIVERY_ROLE variable set.` };
      // "Outside any session" is not established (lib/session-identity.js hidden): inside a sandbox any user can make
      // around a command (a user namespace: bubblewrap, unshare), which hides the session that made it and whose
      // variables can be blanked on the same command line; or in a session hosted inside a role session's unit.
      // No job is written or removed from there, whatever the command names. A dry run writes nothing and still
      // runs. A container the machine's administrator runs is not such a namespace, and installs as a shell does.
      // `run` and `wake` are not refused there: what a pass does is decided by the plugin from the project's
      // record, not by its caller, and the suite's own tests of the host job (the cron line, the job's shim,
      // concurrent runs) run it as a real child inside the suite's sandbox, where it cannot be told from a role
      // session's command in a sandbox of its own.
      const h = SI.hidden(id);
      if (h && installing && (cmd === 'uninstall' || o.apply)) return { code: 1, out: `watchdog.js: ${cmd}${cmd === 'install' ? ' --apply' : ''} is refused: ${h}. What works: run it as a command of the Chief of Staff's or the host manager's own session, outside any sandbox, or from a shell that no Claude session started.` };
      if (said) {
        const t = installTargetOutside(who, o, { env, home, cwd });
        if (t.refused) return { code: 1, out: `watchdog.js: ${cmd} from a role session is the Chief of Staff's and the host manager's, for their own project and the products they serve (${said}): ${t.refused}` };
        root = t.root;
      } else if (id.kind === 'unknown') {
        notes.push(`Note: whether a role session runs this command cannot be read (${id.why}). Nothing here names a role, so it is taken as run from outside any role session.${h && installing ? ' install --apply and uninstall are refused from inside this sandbox.' : ''}`);
      } else if (h && installing) notes.push(`Note: ${h}. install --apply and uninstall are refused from this session.`);
    }
  }
  if (!root) return { code: 2, out: 'watchdog.js: no project found; pass --project <root>' };
  // GitHub is asked for the red pull requests once in a run, however many passes its kicks make
  let redSeen = null;
  const askReds = (q) => redSeen || (redSeen = (reds || ((x) => require('./lib/red-prs.js').read(root, x)))(q));
  if (cmd === 'pass') return rolePass(root, o, { bd, now, team: who.team, rows, env, live, pulls, reds: askReds, ...(id && id.kind === 'role' ? { caller: id.instance } : {}) });
  if (cmd === 'install') return withNotes(install(root, o, { platform, home, env: jobEnv, exec, has, sdFetch: (hostUnit || {}).sdFetch, ...(live !== undefined ? { live } : {}), ...(user ? { user } : {}) }));
  if (cmd === 'uninstall') return withNotes(uninstall(root, { platform, home, env: jobEnv, exec, has }));
  const go = ({ first = true } = {}) => {
    // one directory for this pass (the wakes' scopes, the host manager's start, the directory pass): after
    // a request that cannot reach it, the rest of the pass does not wait again
    const passSd = require('./lib/service-directory.js').passFetch((hostUnit || {}).sdFetch);
    // the kicks that started this run (lib/kick.js) are taken before the record is read: one dropped
    // after this point starts the next pass, so nothing it announces is missed
    // what a pass that broke off leaves behind is found by the next one; a test names the home it is written in
    let mark = null;
    if (cmd === 'run' && first && !o.dryRun && (givenHome || !require('./lib/service-directory.js').isTestRun({ ...process.env, ...env }))) { try { mark = require('./lib/version-target.js').openPass(who.root, { env, home }); } catch (err) { /* the pass goes on without it */ } }
    const kicked = cmd !== 'check' && !o.dryRun ? KICK.take(who.root) : [];
    // what the owner asked for by break glass comes first; whatever goes wrong there never stops the pass
    let glassed = [];
    const asked = {}; // machine: a request about the whole machine was begun, and this pass makes its installs
    if (cmd === 'run' && !o.dryRun) { try { glassed = require('./lib/break-glass.js').serve(who.root, { env, home, now, live, exec, sleep, procs, asked, ...glass }); } catch (err) { glassed = [`Break glass: not served (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`]; } }
    const open = live !== undefined ? live : liveSessions(env.DELIVERY_CLAUDE_BIN || 'claude', env);
    const res = check(who.root, { bd, storeFor, now, team: who.team, rows, record: !(cmd === 'wake' && o.dryRun), live: open, pulls, reds: askReds });
    // looking (check, a dry run) tells nobody and changes no count
    if (cmd !== 'check' && !o.dryRun && first) res.told = tellUnread(who.root, res, { team: who.team, now, env, live: open, ...(deliver ? { deliver } : {}) });
    // messages kept for a retired role another project answers for (lib/inbox.js forwardServed): handed on by the
    // passes that wake, said by the reads; not under the owner's pause, which wakes nobody
    res.handedOn = res.paused || res.unreadable ? [] : (() => { try { return require('./lib/inbox.js').forwardServed(who.root, who.team, { now, dryRun: cmd === 'check' || !!o.dryRun }); } catch (err) { return [`Messages for retired roles: not read (${String(err.message).split('\n')[0]}).`]; } })();
    if (cmd === 'check') {
      if (o.json) return { code: 0, out: JSON.stringify({ paused: res.paused || null, stalls: res.stalls, polls: res.polls, calm: res.calm || null, unreadable: res.unreadable || null, unreadable_parts: res.unreadableParts || [], handed_on: res.handedOn }, null, 2) };
      return { code: 0, out: [...checkLines(res), jobLine(who.root)].join('\n') };
    }
    // hjx.1.6.20.1: a wake still running past its time limit plus the kill grace outlived its supervisor's stop, and
    // would hold every wake of its role with no end: it is ended first, so this pass can wake its role
    const ended = new Set(endedPids(kicked));
    const stoppedLines = [];
    if (cmd === 'run' && first && !o.dryRun) {
      const stopAt = now || new Date().toISOString();
      // a stop from an earlier pass whose group outlived the kill grace is finished with SIGKILL
      for (const k of WD.finishStops(WD.logRows(who.root), { now: Date.parse(stopAt), ...(killFn ? { kill: killFn } : {}) })) {
        WD.log(who.root, { type: 'wake-killed', at: stopAt, pid: k.pid, wake_at: k.wake_at, instance: k.instance, killed: k.killed });
        if (k.killed.length) stoppedLines.push(`Killed: ${k.instance || 'a role'}'s stopped wake (pid ${k.pid}) outlived the kill grace (${k.killed.join(', ')}).`);
      }
      for (const w of WD.overdueWakes(WD.logRows(who.root), { now: Date.parse(stopAt), alive: wakeAlive(ended, stopAt) })) {
        const signalled = (stopWake || WD.stopWake)(w.pid) || [];
        ended.add(w.pid);
        WD.log(who.root, { type: 'wake-stopped', at: stopAt, pid: w.pid, instance: w.instance, wake_at: w.at, signalled, why: 'ran past its time limit plus the kill grace' });
        stoppedLines.push(`Stopped: ${w.instance || 'a role'}'s wake (pid ${w.pid}, started ${w.at}) ran past its time limit plus the kill grace; the role can be woken again.`);
      }
    }
    const woke = [...stoppedLines, ...res.handedOn, ...wake(who.root, res, { now, dryRun: o.dryRun, env, live, spawn, home, ended, sdFetch: passSd, ...(deliver ? { deliver } : {}), ...(stopWake ? { stopWake } : {}) })];
    if (res.unreadable && cmd !== 'check' && !o.dryRun && first) woke.push(...wakeForUnread(who.root, { team: who.team, now, env, live: open, spawn, home, ended, sdFetch: passSd, ...(deliver ? { deliver } : {}), ...(stopWake ? { stopWake } : {}) }));
    // every cycle, the test runs' leftovers in the host's temp directory go (dec-chief-of-staff-000211):
    // a server is never left for a restart or a person to clean; a failing sweep never stops the wakes
    // after the wakes, so a role a wake now runs is seen running
    let revived = [];
    let upgraded = [];
    if (cmd === 'run' && (first || asked.machine)) {
      const own = { failed: [] }; // what this pass's own upgrade could not do
      upgraded = (autoUp || autoUpgrade)(who.root, { env, home, now, dryRun: !!o.dryRun, broke: Boolean(mark && mark.broke), deps: upgradeDeps, own });
      if (!o.dryRun) { try { glassed.push(...require('./lib/go-back.js').finish({ env, home, now, live, ...glass }, own.failed), ...require('./lib/go-back.js').tell({ env, home, now, ...glass })); } catch (err) { glassed.push(`Break glass: how the last request about the version ended is not known (${String((err && err.message) || err).split('\n')[0].slice(0, 200)}).`); } }
    }
    if (cmd === 'run' && first) {
      try { revived = (revive || defaultRevive)(who.root, { team: who.team, env, now, dryRun: !!o.dryRun, bd, live, exec, sleep }).map((l) => `Team: ${l}`); } catch (err) { revived = [`Team: the missing role sessions were not checked (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`]; }
    }
    let swept = kicked.length ? [`Kicked: ${kicked.length} (${[...new Set(kicked.map((k) => k.replace(/^\S+\s*/, '').replace(/ \(pid \d+\)$/, '') || 'a kick'))].join('; ').slice(0, 300)})`] : [];
    if (cmd === 'run' && first) {
      // a job installed before the kick watch existed gets it here, so an update needs no reinstall
      const kw = o.dryRun ? null : ensureKickWatch(who.root, { home, exec });
      if (kw) swept.push(kw);
      // the project's script launcher (lib/launcher.js) is kept present and current every cycle, so
      // briefs and reality-check steps that name it work even when no role session has started since a
      // clone or a cleanup; a failure is reported and never stops the wakes
      const lp = o.dryRun ? null : LAUNCHER.ensureLauncher(who.root, PLUGIN_ROOT, env.CLAUDE_CONFIG_DIR);
      if (lp) swept.push(`launcher: ${lp}`);
      const js = o.dryRun ? null : refreshShim(who.root);
      if (js) swept.push(js);
      // a run inside the sealed test runner never touches the host's own units unless a test hands it fakes
      const sealed = require('./lib/service-directory.js').isTestRun(env);
      const hm = o.dryRun || hostUnit === false || (!hostUnit && sealed) ? null : ensureHostManager(who.root, { home, exec, now, env, has, ...(live !== undefined ? { live } : {}), ...(hostUnit || {}), sdFetch: passSd });
      if (hm) swept.push(hm);
      const fd = o.dryRun || hostUnit === false || (!hostUnit && sealed) ? null : ensureFrontDoor(who.root, { home, exec, now, ...(hostUnit || {}), sdFetch: passSd });
      if (fd) swept.push(fd);
      // the plugin's units in the owner's service directory: registered, refreshed while active, removed when gone
      const sd = o.dryRun || hostUnit === false || (!hostUnit && sealed) ? null : directoryPass(who.root, { home, exec, ...(hostUnit || {}), sdFetch: passSd });
      if (sd) swept.push(sd);
      try {
        const S = require('./testing/sweep.js');
        // a dry run says what the sweep would remove and removes nothing
        const r = (sweep || S.sweep)({ dryRun: !!o.dryRun });
        if (r.removed.length || r.failed.length) swept.push(...S.summary(r, !!o.dryRun).split('\n'));
      } catch (err) { swept.push(`sweep: failed (${String(err && err.message || err).slice(0, 200)})`); }
    }
    if (cmd === 'run' && !o.dryRun) notePass(who.root, res, woke, { now, first });
    if (mark) mark.close();
    const out = cmd === 'run' ? [`${now || new Date().toISOString()} watchdog`, ...glassed, ...swept, ...checkLines(res), ...woke, ...upgraded, ...revived] : res.unreadable ? [...checkLines(res), ...woke] : (woke.length ? woke : checkLines(res));
    return { code: 0, out: out.join('\n') };
  };
  if (cmd === 'check' || o.dryRun) return go();
  // kicks dropped while this run went (a message sent, a wake that ended) are taken by another pass
  // under the same lock, a few at most: the scheduler starts a new run for any left after that
  const drain = () => {
    const outs = [go()];
    for (let i = 0; i < KICK_PASSES - 1 && KICK.waiting(who.root); i++) outs.push(go({ first: false }));
    return { code: 0, out: outs.map((x) => x.out).join('\n') };
  };
  const r = withRunLock(who.root, drain, { waitMs: KICK.waiting(who.root) ? (lockWaitMs !== undefined ? lockWaitMs : KICK_LOCK_WAIT_MS) : 0 });
  return r || { code: 0, out: 'Another watchdog run holds the lock; this one does nothing.' };
}

module.exports = { wake, lingerLines, installTarget, installTargetOutside, knownProduct, autoUpgrade, ensureFrontDoor, spawnWake, main, defaultRevive, liveSessions, wakeAlive, checkLines, jobFiles, shimBody, refreshShim, everySeconds, roleContext, kickWatchUnit, tagOf, sdq, sdPct, jobPath, ensureHostManager, hostManagerSetup, teamSessionsHere, directoryPass };

if (require.main === module) {
  let r;
  // the real processes above this one, whatever a module loaded before this script may have set
  try { r = main(process.argv.slice(2), { procs: SI.realProcs() }); } catch (err) { r = { code: 2, out: `watchdog.js: ${err.message}\n${USAGE}` }; }
  (r.code ? process.stderr : process.stdout).write(`${r.out}\n`);
  process.exitCode = r.code;
}

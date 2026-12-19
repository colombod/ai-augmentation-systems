// scripts/lib/host-capacity.js — how many role sessions one machine runs (team-runtime-26).
//
// The owner's rule (dec-chief-of-staff-000044): the plugin must never bring the machine to a halt. Each role
// session is a `claude remote-control` server, and every start path (start.js --launch, host-manager.js
// run-session and install-role, team-revive's start pass) used to stack another without counting. Before a
// start, the servers this host already runs are counted, across every team on it, since the machine is what
// halts; at the limit nothing is started and the line says which limit, how many run, and where to change it.
//
// The limit is budget.role_servers_cap in team.json, a whole number of at least 1; unset, 8 (the owner's
// answer, dec-chief-of-staff-000074: "Wintermute runs at most 8 role sessions at once across all teams; a
// 9th start is refused with a message naming the setting"). A count that cannot be read is never zero:
// nothing starts.
const DEFAULT_CAP = 8;
const KEY = 'budget.role_servers_cap';

// A process is a role server when the program it runs is claude (its first word, or node's first argument,
// is a path named claude) and its arguments hold remote-control. A shell whose command text merely holds
// `claude remote-control` (the bash -c a Claude Code session runs a command in) is its parent, not a
// second server, so it is not counted.
const isServer = (args) => {
  const words = String(args).trim().split(/\s+/);
  const base = (w) => String(w || '').split('/').pop();
  const prog = /^node(js)?$/.test(base(words[0])) ? 1 : 0;
  return base(words[prog]) === 'claude' && words.slice(prog + 1).includes('remote-control');
};

// The front door (lib/front-door.js, team-runtime-28) is told by the directory it runs in, its own: its
// --name is the host's. A server whose directory cannot be read is not taken for it.
const readCwd = (pid) => { try { return require('fs').readlinkSync(`/proc/${pid}/cwd`); } catch (err) { return null; } };
function frontDoorTest({ cwdOf, frontDoorDir } = {}) {
  let dir = frontDoorDir;
  if (dir === undefined) { try { dir = require('./front-door.js').spec({ env: process.env }).dir; } catch (err) { dir = null; } }
  if (!dir) return () => false;
  const real = (p) => { try { return require('fs').realpathSync(p); } catch (err) { return require('path').resolve(p); } };
  const want = real(dir);
  const of = cwdOf || readCwd;
  return (pid) => { const c = of(pid); return Boolean(c) && real(c) === want; };
}

// The role servers running on this host: { count, pids } from one process list, or { unreadable } with why.
// ps(): the `pid args` lines (team-revive.js psAll). The front door is not a role server and is not counted
// (cwdOf(pid) and frontDoorDir tell it; by default /proc/<pid>/cwd and its directory on this host).
function serversRunning({ ps, cwdOf, frontDoorDir } = {}) {
  const isFrontDoor = frontDoorTest({ cwdOf, frontDoorDir });
  const TR = require('../team-revive.js');
  let text;
  try { text = String((ps || TR.psAll)()); } catch (err) { return { unreadable: `the process list could not be read (${String((err && err.message) || err).split('\n')[0].slice(0, 120)})` }; }
  if (!text.trim()) return { unreadable: 'the process list was empty' };
  const pids = [];
  for (const l of text.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(l);
    if (m && isServer(m[2]) && !pids.includes(Number(m[1])) && !isFrontDoor(Number(m[1]))) pids.push(Number(m[1]));
  }
  return { count: pids.length, pids };
}

// { cap, from: 'team.json' | 'default' }: the team's own value when it is a whole number of at least 1;
// anything else is the default (manifest.js names a wrong value as a problem).
function capOf(team) {
  const v = team && team.budget ? team.budget.role_servers_cap : undefined;
  return Number.isInteger(v) && v >= 1 ? { cap: v, from: 'team.json' } : { cap: DEFAULT_CAP, from: 'default' };
}

const where = (c) => `${KEY} in team.json, ${c.from === 'default' ? 'default' : 'set there'}`;

// The counted servers that run in `dir` (a role's own directory): pids, from running.pids and cwdOf(pid)
// (/proc/<pid>/cwd by default). A role whose own server runs there with no open session is one of the
// servers its start is counted against; the held line names it, since stopping it frees the place.
function ownServers(running, { dir, cwdOf } = {}) {
  if (!dir || !running || !Array.isArray(running.pids)) return [];
  const real = (p) => { try { return require('fs').realpathSync(p); } catch (err) { return require('path').resolve(p); } };
  const want = real(dir);
  const of = cwdOf || readCwd;
  return running.pids.filter((pid) => { const c = of(pid); return Boolean(c) && real(c) === want; });
}

// Whether `starting` more role servers may start now. running: serversRunning's result. starting: how many,
// named by `what` (an instance, or a list). own: ownServers' pids, the role's own server among those counted.
// -> { ok, line, cap, from, count }.
function check({ team, running, starting = 1, what = 'a role session', own = [] } = {}) {
  const c = capOf(team);
  if (!running || running.unreadable !== undefined || !Number.isInteger(running.count)) {
    return { ok: false, ...c, count: null, line: `Not started: the role servers this host runs could not be counted (${(running && running.unreadable) || 'no count'}), so the limit (${c.cap}, ${where(c)}) cannot be checked; nothing was started.` };
  }
  const n = running.count;
  if (n + starting <= c.cap) return { ok: true, ...c, count: n, line: null };
  const base = `Not started: this host runs ${n} role server${n === 1 ? '' : 's'} and the limit is ${c.cap} (${where(c)}); starting ${what} would make ${n + starting}.`;
  if (!own.length) return { ok: false, ...c, count: n, line: `${base} Stop one, or raise the limit.` };
  const pids = own.join(', ');
  return { ok: false, ...c, count: n, own, line: `${base} ${own.length === 1 ? 'One of them is' : `${own.length} of them are`} ${what}'s own Remote Control server${own.length === 1 ? '' : 's'} (pid ${pids}), running in its role directory with no open session, so it counts against its own start: stop it (kill ${pids}) and ${what} starts in its place; or stop another, or raise the limit.` };
}

// The count line a dry run prints, whether or not a start would pass.
function countLine({ team, running }) {
  const c = capOf(team);
  if (!running || !Number.isInteger(running.count)) return `role servers on this host: not known (${(running && running.unreadable) || 'no count'}); the limit is ${c.cap} (${where(c)})`;
  return `role servers on this host: ${running.count} running; the limit is ${c.cap} (${where(c)})`;
}

// A wrong budget.role_servers_cap, as a manifest problem; null when it is unset or right.
function capProblem(team) {
  const b = team && team.budget;
  if (!b || typeof b !== 'object' || b.role_servers_cap === undefined) return null;
  const v = b.role_servers_cap;
  return Number.isInteger(v) && v >= 1 ? null : `team.json: ${KEY} must be a whole number of at least 1 (the most role sessions this host runs at once, across all teams; ${DEFAULT_CAP} when unset), got ${JSON.stringify(v)}`;
}

// ---- places (team-runtime-27): where a session can start on this host, and how many are free ----
//
// A place is room for one session on a Remote Control server of this host: a role server holds one
// (--capacity 1), a front door more. The Claude app says "Max sessions started" for the device when every
// server on it is full; this is the read that says so first, in the status and the briefing.
// A server started without --capacity takes claude remote-control's own default, 32.
const DEFAULT_SERVER_CAPACITY = 32;
const argOf = (words, flag) => { const i = words.indexOf(flag); return i >= 0 && i + 1 < words.length ? words[i + 1] : null; };

// The servers in one process list: { servers: [{ pid, name, capacity, kind }] }, or { unreadable }.
function servers({ ps, cwdOf, frontDoorDir } = {}) {
  const isFrontDoor = frontDoorTest({ cwdOf, frontDoorDir });
  const TR = require('../team-revive.js');
  let text;
  try { text = String((ps || TR.psAll)()); } catch (err) { return { unreadable: `the process list could not be read (${String((err && err.message) || err).split('\n')[0].slice(0, 120)})` }; }
  if (!text.trim()) return { unreadable: 'the process list was empty' };
  const out = [];
  for (const l of text.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(l);
    if (!m || !isServer(m[2]) || out.some((x) => x.pid === Number(m[1]))) continue;
    const words = m[2].trim().split(/\s+/);
    const c = Number(argOf(words, '--capacity'));
    const capacity = Number.isInteger(c) && c >= 1 ? c : DEFAULT_SERVER_CAPACITY;
    const name = argOf(words, '--name');
    // a role server holds one session (team-revive's STAY_UP); the front door (team-runtime-28) is named
    // so; any other server (one started by hand) is counted all the same
    const kind = isFrontDoor(Number(m[1])) || (name && /front-door/.test(name)) ? 'front-door' : capacity === 1 ? 'role' : 'other';
    out.push({ pid: Number(m[1]), name, capacity, kind });
  }
  return { servers: out };
}

// Each server as a place row: { server, name, dir, kind, used, allowed }, or { unreadable } when the open
// sessions or a session's server cannot be read (never read as none used). live: the open sessions
// (claude agents --json; null when unreadable); serverOf(pid): team-revive's, the server a session runs
// under; cwdOf(pid): the server's directory, or null.
function places({ live, servers: list, serverOf, cwdOf } = {}) {
  if (!list || list.unreadable) return { unreadable: (list && list.unreadable) || 'the servers could not be read' };
  if (!Array.isArray(live)) return { unreadable: 'the open sessions could not be listed (claude agents --json)' };
  const of = serverOf || ((pid) => require('../team-revive.js').serverOf(pid));
  const used = new Map();
  for (const s of live) {
    if (!s || !s.pid) continue;
    const srv = of(s.pid);
    if (srv && srv.unreadable) return { unreadable: `the server of session ${s.sessionId || s.pid} could not be read (${srv.unreadable})` };
    if (srv && srv.pid) used.set(srv.pid, (used.get(srv.pid) || 0) + 1);
  }
  const dir = (pid) => { try { return cwdOf ? cwdOf(pid) : require('fs').readlinkSync(`/proc/${pid}/cwd`); } catch (err) { return null; } };
  return { rows: list.servers.map((x) => ({ server: x.pid, name: x.name, dir: dir(x.pid), kind: x.kind, used: Math.min(used.get(x.pid) || 0, x.capacity), allowed: x.capacity })) };
}

// { used, allowed, free, none, line, noneLine } for a host's place rows.
function summary(rows, host) {
  const used = rows.reduce((n, r) => n + r.used, 0);
  const allowed = rows.reduce((n, r) => n + r.allowed, 0);
  const free = allowed - used;
  const none = free <= 0;
  return {
    used, allowed, free, none,
    // a place is room for a session started from the Claude app, which is not the role-session limit
    // (roleLine): the line says which it counts (jpqb.3.1)
    line: `${host}: ${used} of ${allowed} places used, ${free} free for sessions started from the Claude app`,
    noneLine: none ? `No place is free on ${host}: every session place is in use, so a session cannot be started from the Claude app there. Stop an idle role session (start.js --migrate shows which), or install the front door (start.js --migrate --apply).` : null,
  };
}

// The role sessions this host runs against the owner's limit (team-runtime-26), labelled apart from the
// places: { count, cap, from, line } or { unreadable, cap, from, line }. An unreadable count prints no number.
function roleSessions({ team, running, host }) {
  const c = capOf(team);
  if (!running || running.unreadable !== undefined || !Number.isInteger(running.count)) {
    return { ...c, unreadable: (running && running.unreadable) || 'no count', line: `Role sessions on ${host}: could not be read (${(running && running.unreadable) || 'no count'}); the limit is set by ${KEY} in team.json` };
  }
  const n = running.count;
  const full = n >= c.cap ? '; at the limit, no other role session can start' : '';
  return { ...c, count: n, line: `Role sessions on ${host}: ${n} running; the limit is ${c.cap} (${where(c)})${full}` };
}

// This host's places and role sessions, read now from one process list: { host, rows, summary, roles } or
// { host, unreadable, roles }. deps: team (for the limit), ps, live (a list, null, or a function), serverOf,
// cwdOf, env (for the session list when live is not given).
function hostPlaces({ host, team, ps, live, serverOf, cwdOf, frontDoorDir, env = process.env } = {}) {
  // one read of the process list serves both counts, so they never disagree on which servers run
  let text; let failed = null;
  try { text = String((ps || require('../team-revive.js').psAll)()); } catch (err) { failed = err; }
  const once = () => { if (failed) throw failed; return text; };
  const roles = roleSessions({ team, running: serversRunning({ ps: once, cwdOf, frontDoorDir }), host });
  // the servers first: with none readable the open sessions are not asked for at all
  const list = servers({ ps: once, cwdOf, frontDoorDir });
  let sessions = null;
  if (!list.unreadable) {
    try { sessions = typeof live === 'function' ? live() : live !== undefined ? live : require('../host-manager.js').sessionsNow({ env }); } catch (err) { sessions = null; }
  }
  const p = places({ live: sessions, servers: list, serverOf, cwdOf });
  if (p.unreadable) return { host, unreadable: p.unreadable, roles };
  return { host, rows: p.rows, summary: summary(p.rows, host), roles };
}

// Every host the team runs on, this one read now and the others { host, elsewhere: true }: a process list
// is only readable on its own machine. deps: host (this host's name), and hostPlaces's.
function teamPlaces(team, { host, env = process.env, ...deps } = {}) {
  const here = host || require('./team-revive.js').hostOf(env);
  const hosts = [here];
  for (const r of ((team && team.roles) || [])) if (r && r.host && !r.retired && !hosts.includes(r.host)) hosts.push(r.host);
  return hosts.map((h) => (h === here ? hostPlaces({ host: h, team, env, ...deps }) : { host: h, elsewhere: true }));
}

// The table and lines team-status prints for each host. An unreadable read says so and never a count.
function placeLines(list) {
  const out = [];
  for (const p of list || []) {
    if (p.elsewhere) { out.push(`Places on ${p.host}: not read from here (run team-status on ${p.host})`); continue; }
    if (p.unreadable) { out.push(`Places on ${p.host}: could not be read (${p.unreadable})`); if (p.roles) out.push(p.roles.line); continue; }
    out.push(`Places on ${p.host} (where a session can start from the Claude app):`, '| Server | Directory | Kind | Places used |', '|---|---|---|---|');
    for (const r of p.rows) out.push(`| ${r.name || r.server} | ${r.dir || '-'} | ${r.kind} | ${r.used} of ${r.allowed} |`);
    if (!p.rows.length) out.push('| (no Remote Control server runs here) | - | - | 0 of 0 |');
    out.push(p.summary.line);
    if (p.summary.noneLine) out.push(p.summary.noneLine);
    if (p.roles) out.push(p.roles.line);
  }
  return out;
}

// One plain line per host on its places for the owner's briefing, and for the host read here the role
// sessions against their limit on a line of its own.
function briefLines(list) {
  const out = [];
  for (const p of list || []) {
    if (p.elsewhere) { out.push(`${p.host}: places not read from this host.`); continue; }
    if (p.unreadable) out.push(`${p.host}: the free places could not be read.`);
    else if (p.summary.none) out.push(`${p.host}: no place is free to start a session from your phone, until the team stops an idle role session or installs the front door.`);
    else out.push(`${p.summary.line}.`);
    if (!p.roles) continue;
    out.push(p.roles.unreadable !== undefined ? `Role sessions on ${p.host}: could not be read.`
      : `Role sessions on ${p.host}: ${p.roles.count} running; the limit is ${p.roles.cap}${p.roles.count >= p.roles.cap ? ', so no other role session can start' : ''}.`);
  }
  return out;
}

module.exports = { DEFAULT_CAP, DEFAULT_SERVER_CAPACITY, servers, places, summary, roleSessions, hostPlaces, teamPlaces, placeLines, briefLines, KEY, isServer, serversRunning, ownServers, capOf, check, countLine, capProblem };

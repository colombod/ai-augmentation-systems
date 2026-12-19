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

// The role servers running on this host: { count, pids } from one process list, or { unreadable } with why.
// ps(): the `pid args` lines (team-revive.js psAll).
function serversRunning({ ps } = {}) {
  const TR = require('../team-revive.js');
  let text;
  try { text = String((ps || TR.psAll)()); } catch (err) { return { unreadable: `the process list could not be read (${String((err && err.message) || err).split('\n')[0].slice(0, 120)})` }; }
  if (!text.trim()) return { unreadable: 'the process list was empty' };
  const pids = [];
  for (const l of text.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(l);
    if (m && isServer(m[2]) && !pids.includes(Number(m[1]))) pids.push(Number(m[1]));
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

// Whether `starting` more role servers may start now. running: serversRunning's result. starting: how many,
// named by `what` (an instance, or a list). -> { ok, line, cap, from, count }.
function check({ team, running, starting = 1, what = 'a role session' } = {}) {
  const c = capOf(team);
  if (!running || running.unreadable !== undefined || !Number.isInteger(running.count)) {
    return { ok: false, ...c, count: null, line: `Not started: the role servers this host runs could not be counted (${(running && running.unreadable) || 'no count'}), so the limit (${c.cap}, ${where(c)}) cannot be checked; nothing was started.` };
  }
  const n = running.count;
  if (n + starting <= c.cap) return { ok: true, ...c, count: n, line: null };
  return { ok: false, ...c, count: n, line: `Not started: this host runs ${n} role server${n === 1 ? '' : 's'} and the limit is ${c.cap} (${where(c)}); starting ${what} would make ${n + starting}. Stop one, or raise the limit.` };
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

module.exports = { DEFAULT_CAP, KEY, isServer, serversRunning, capOf, check, countLine, capProblem };

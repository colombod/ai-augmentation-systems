// scripts/lib/auto-upgrade.js — the host-level state of the watchdog's automatic upgrade (watchdog.js autoUpgrade).
// Owner rule, 2026-12-21: every team is upgraded when a release is out; mixed versions are never allowed. The
// upgrade is whole-host, so it is throttled and locked per HOST, not per project: N projects' watchdogs share one
// stamp and one lock, kept beside the host manager's other state (lib/host-manager.js stateDir).
//   - an attempt that needs installs runs at most once an hour; a failed attempt backs off 1 h, 2 h, 4 h, ... up to 24 h;
//   - the look for a new release (the marketplace refresh) is at most hourly too;
//   - one upgrade runs at a time on the host: a second runner finds the lock and does nothing.
// A run of upgrade-teams.js by hand never reads or writes this state.
const fs = require('fs');
const path = require('path');

const HOUR = 3600e3;
const CAP = 24 * HOUR;
const BUDGET_MS = 20 * 60e3;

const dir = (env, home) => require('./host-manager.js').stateDir(env, home);
const stampFile = (env, home) => path.join(dir(env, home), 'auto-upgrade.json');
const lockFile = (env, home) => path.join(dir(env, home), 'auto-upgrade.lock');

// { lookedAt, nextAt, failures, lastAt, lastResult, teams }; a file that is not there or cannot be read is a first run.
// A field that is not what it should be is dropped, so a damaged stamp is a first run and not an error at every
// pass; with `now`, a time ahead of the clock (the clock was set back, or the file is wrong) cannot hold the
// upgrade off for longer than the rules allow: a look dated ahead is due, a next attempt is at most CAP away.
function read(env, home, now) {
  let j = {};
  try { j = JSON.parse(fs.readFileSync(stampFile(env, home), 'utf8')); } catch (err) { j = {}; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) j = {};
  const out = {};
  const iso = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);
  for (const k of ['lookedAt', 'nextAt', 'lastAt']) if (iso(j[k])) out[k] = j[k];
  if (Number.isInteger(j.failures) && j.failures >= 0) out.failures = j.failures;
  if (j.lastResult === 'ok' || j.lastResult === 'failed') out.lastResult = j.lastResult;
  // teams: { root: hash of the team.json the last full upgrade applied there }; stuck: { root: looks in a row that could
  // not bring it up to date }; pending: a retired role's install waits for its session to end (watchdog.js autoUpgrade)
  if (j.teams && typeof j.teams === 'object' && !Array.isArray(j.teams)) out.teams = Object.fromEntries(Object.entries(j.teams).filter(([, v]) => typeof v === 'string'));
  if (j.stuck && typeof j.stuck === 'object' && !Array.isArray(j.stuck)) out.stuck = Object.fromEntries(Object.entries(j.stuck).filter(([, v]) => Number.isInteger(v)));
  if (j.pending === true) out.pending = true;
  // checked: the release last compared with the review record of the team that builds the plugin (lib/release-record.js)
  if (j.checked && typeof j.checked.version === 'string' && (j.checked.sha === null || /^[0-9a-f]{40}$/.test(j.checked.sha))) out.checked = { version: j.checked.version, sha: j.checked.sha };
  // told: the release that team's Delivery Manager was told is installed
  if (typeof j.told === 'string') out.told = j.told;
  // held: the roots of the projects the last full upgrade held back: none of their sessions is restarted until a later one
  if (Array.isArray(j.held)) out.held = j.held.filter((x) => typeof x === 'string');
  const t = now ? Date.parse(now) : NaN;
  if (Number.isFinite(t)) {
    if (out.lookedAt && Date.parse(out.lookedAt) > t) delete out.lookedAt;
    if (out.nextAt && Date.parse(out.nextAt) > t + CAP) out.nextAt = new Date(t + CAP).toISOString();
  }
  return out;
}
function write(env, home, state) {
  fs.mkdirSync(dir(env, home), { recursive: true });
  const f = stampFile(env, home);
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(state));
  fs.renameSync(`${f}.tmp`, f);
}

const backoffMs = (failures) => Math.min(CAP, HOUR * 2 ** Math.max(0, failures - 1));
const due = (iso, now) => !iso || !(Date.parse(iso) > Date.parse(now));
const plus = (now, ms) => new Date(Date.parse(now) + ms).toISOString();

// the state after an attempt: a failed one backs off, any other waits an hour
function afterAttempt(state, { ok, now }) {
  const failures = ok ? 0 : (state.failures || 0) + 1;
  return { ...state, failures, lastAt: now, lastResult: ok ? 'ok' : 'failed', nextAt: plus(now, ok ? HOUR : backoffMs(failures)) };
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };
const GUARD_MS = 60e3;

// Take the host's upgrade lock without waiting. -> { release } or { held: line }.
// The lock is made whole: its text is written to a file of this taker's own and linked into place, so no reader
// ever sees it empty, and a link never replaces a lock that is there. It is stale when its process is gone (on
// this host), or it is older than the attempt budget plus a margin; a lock that cannot be read is stale only once
// the file itself is that old.
// The lock file is only ever removed by a process that holds the guard (auto-upgrade.lock.takeover, taken the
// same way): the taker of a stale lock reads the lock again under the guard and removes it only if it is still
// the one it judged; release() removes it only if it is still this taker's. So the lock cannot change between
// the check and the removal, a live lock is never moved, and there is no moment in a takeover when a third
// process can slip in. A guard is held for a few file calls; one older than a minute was left by a process that
// died holding it and is removed. What is left, and accepted: several takers arriving in the instant after such a
// death, or a guard holder that is alive but stopped for over a minute in the middle of those few calls, can let a
// second taker in. A release that cannot get the guard within a second leaves the lock; the watchdog is a one-shot
// process, so that lock is stale as soon as the process ends.
// Files a killed taker left (its own text file, an old guard) are swept once they are older than the lock's limit.
function take(env, home, { now, staleMs = BUDGET_MS + 10 * 60e3, pid = process.pid, host = require('os').hostname() } = {}) {
  try { fs.mkdirSync(dir(env, home), { recursive: true }); } catch (err) { return { held: `the host's upgrade lock could not be taken (${err.code || err.message})` }; }
  const f = lockFile(env, home);
  const guard = `${f}.takeover`;
  const token = require('crypto').randomBytes(8).toString('hex');
  const mine = JSON.stringify({ pid, host, at: now, token });
  const own = `${f}.${token}`;
  const readLock = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch (err) { return null; } };
  const mtime = (file) => { try { return fs.statSync(file).mtimeMs; } catch (err) { return null; } };
  // run fn holding the guard -> fn's value, or undefined when the guard is another's
  const guarded = (fn) => {
    const g = `${guard}.${token}`;
    try {
      fs.writeFileSync(g, mine);
      try { fs.linkSync(g, guard); } catch (err) {
        const m = mtime(guard);
        if (err.code === 'EEXIST' && m !== null && Date.now() - m > GUARD_MS) { try { fs.unlinkSync(guard); } catch (e) { /* gone */ } }
        return undefined;
      }
      try { return fn(); } finally { if (readLock(guard) === mine) { try { fs.unlinkSync(guard); } catch (err) { /* gone */ } } }
    } catch (err) { return undefined; } finally { try { fs.unlinkSync(g); } catch (err) { /* gone */ } }
  };
  const release = () => {
    for (let i = 0; i < 50; i++) {
      if (readLock(f) !== mine) return; // not this taker's any more: a successor's, or gone
      if (guarded(() => { if (readLock(f) === mine) { try { fs.unlinkSync(f); } catch (err) { /* gone */ } } return true; })) return;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); // the guard is another's for a moment
    }
  };
  const isStale = (text) => {
    let held = null;
    try { held = JSON.parse(text); } catch (e) { held = null; }
    const t = Date.parse(now);
    if (held && typeof held === 'object' && Number.isFinite(Date.parse(held.at))) {
      const sameHost = !held.host || held.host === host;
      return { held, stale: t - Date.parse(held.at) > staleMs || (sameHost && Number.isInteger(held.pid) && held.pid > 0 && !alive(held.pid)) };
    }
    const m = mtime(f);
    return { held: null, stale: m !== null && Date.now() - m > staleMs };
  };
  try {
    for (const n of fs.readdirSync(path.dirname(f))) { // what a killed taker left
      const file = path.join(path.dirname(f), n);
      if (n.startsWith(`${path.basename(f)}.`) && n !== path.basename(guard)) { const m = mtime(file); if (m !== null && Date.now() - m > staleMs) { try { fs.unlinkSync(file); } catch (e) { /* gone */ } } }
    }
  } catch (err) { /* nothing to sweep */ }
  try {
    try { fs.writeFileSync(own, mine); } catch (err) { return { held: `the host's upgrade lock could not be taken (${err.code || err.message})` }; }
    for (let tries = 0; tries < 2; tries++) {
      try { fs.linkSync(own, f); return { release }; } catch (err) { if (err.code !== 'EEXIST') return { held: `the host's upgrade lock could not be taken (${err.code || err.message})` }; }
      const text = readLock(f);
      if (text === null) continue; // released just now: try again
      const j = isStale(text);
      const heldLine = `another upgrade holds the host's upgrade lock${j.held && j.held.at ? ` (since ${j.held.at})` : ''}`;
      if (!j.stale || tries > 0) return { held: heldLine };
      // under the guard: still the lock that was judged? then it is removed, and the next turn links this taker's
      const removed = guarded(() => { if (readLock(f) !== text) return false; try { fs.unlinkSync(f); } catch (e) { /* gone */ } return true; });
      if (removed === undefined) return { held: `${heldLine}; a takeover of it is under way` };
    }
    return { held: 'another upgrade took the host\'s upgrade lock first' };
  } finally { try { fs.unlinkSync(own); } catch (err) { /* gone */ } }
}

module.exports = { read, write, due, plus, afterAttempt, backoffMs, take, stampFile, lockFile, GUARD_MS, HOUR, CAP, BUDGET_MS };

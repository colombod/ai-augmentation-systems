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

// { lookedAt, nextAt, failures, lastAt, lastResult }; a file that is not there or cannot be read is a first run.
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

// Take the host's upgrade lock without waiting. -> { release } or { held: line }.
// The lock is made whole: its text is written to a file of this taker's own and linked into place, so no reader
// ever sees it empty. It is stale when its process is gone (on this host), or it is older than the attempt budget
// plus a margin; a lock that cannot be read is stale only once the file itself is that old. A stale lock is taken
// over by renaming it away, which one taker alone can do, and the taker checks that what it moved is the lock it
// judged: if another had taken the lock in between, it is put back. release() removes the lock only while it is
// still this taker's, so a run that outlived its lock never removes its successor's.
function take(env, home, { now, staleMs = BUDGET_MS + 10 * 60e3, pid = process.pid, host = require('os').hostname() } = {}) {
  fs.mkdirSync(dir(env, home), { recursive: true });
  const f = lockFile(env, home);
  const token = require('crypto').randomBytes(8).toString('hex');
  const mine = JSON.stringify({ pid, host, at: now, token });
  const own = `${f}.${token}`;
  const readLock = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch (err) { return null; } };
  const release = () => { if (readLock(f) === mine) { try { fs.unlinkSync(f); } catch (err) { /* gone */ } } };
  try {
    fs.writeFileSync(own, mine);
    for (let tries = 0; tries < 2; tries++) {
      try { fs.linkSync(own, f); return { release }; } catch (err) { if (err.code !== 'EEXIST') return { held: `the host's upgrade lock could not be taken (${err.code || err.message})` }; }
      const text = readLock(f);
      if (text === null) continue; // released just now: try again
      let held = null;
      try { held = JSON.parse(text); } catch (e) { held = null; }
      const t = Date.parse(now);
      let stale;
      if (held && typeof held === 'object' && Number.isFinite(Date.parse(held.at))) {
        const sameHost = !held.host || held.host === host;
        stale = t - Date.parse(held.at) > staleMs || (sameHost && Number.isInteger(held.pid) && !alive(held.pid));
      } else {
        let m = t; try { m = fs.statSync(f).mtimeMs; } catch (e) { m = t; }
        stale = Date.now() - m > staleMs;
      }
      if (!stale || tries > 0) return { held: `another upgrade holds the host's upgrade lock${held && held.at ? ` (since ${held.at})` : ''}` };
      const aside = `${f}.stale.${token}`;
      try { fs.renameSync(f, aside); } catch (e) { continue; } // another taker moved it first
      if (readLock(aside) !== text) { try { fs.linkSync(aside, f); } catch (e) { /* a newer lock is in place */ } }
      try { fs.unlinkSync(aside); } catch (e) { /* gone */ }
    }
    return { held: 'the host\'s upgrade lock could not be taken' };
  } finally { try { fs.unlinkSync(own); } catch (err) { /* gone */ } }
}

module.exports = { read, write, due, plus, afterAttempt, backoffMs, take, stampFile, lockFile, HOUR, CAP, BUDGET_MS };

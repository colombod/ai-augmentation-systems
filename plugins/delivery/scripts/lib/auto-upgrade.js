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

// { lookedAt, nextAt, failures, lastAt, lastResult }; a file that is not there or cannot be read is a first run
function read(env, home) {
  try {
    const j = JSON.parse(fs.readFileSync(stampFile(env, home), 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch (err) { return {}; }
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

// Take the host's upgrade lock without waiting. -> { release } or { held: line }. A lock whose process is gone, or
// older than the attempt budget plus a margin, is taken over.
function take(env, home, { now, staleMs = BUDGET_MS + 10 * 60e3, pid = process.pid } = {}) {
  fs.mkdirSync(dir(env, home), { recursive: true });
  const f = lockFile(env, home);
  for (let tries = 0; tries < 2; tries++) {
    try {
      const fd = fs.openSync(f, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid, at: now }));
      fs.closeSync(fd);
      return { release: () => { try { fs.unlinkSync(f); } catch (err) { /* gone */ } } };
    } catch (err) {
      let held = null;
      try { held = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { held = null; }
      const old = !held || !alive(held.pid) || Date.parse(now) - Date.parse(held.at) > staleMs;
      if (old && tries === 0) { try { fs.unlinkSync(f); } catch (e) { /* taken by another */ } continue; }
      return { held: `another upgrade holds the host's upgrade lock${held && held.at ? ` (since ${held.at})` : ''}` };
    }
  }
  return { held: 'the host\'s upgrade lock could not be taken' };
}

module.exports = { read, write, due, plus, afterAttempt, backoffMs, take, stampFile, lockFile, HOUR, CAP, BUDGET_MS };

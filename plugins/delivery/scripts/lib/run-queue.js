// scripts/lib/run-queue.js — one whole test run at a time on this host. A suite takes the machine for minutes, and two at
// once make each other slow enough to fail. Each run has a ticket file, <state>/delivery/checks/queue/<when>-<pid>.json,
// holding its process number and that process's start time; the oldest live one runs. A ticket whose process is gone, or
// whose number another process has now, is removed by whoever looks next, so a run that was killed holds nobody up.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { withLock } = require('./lock.js');

const EVERY_MS = 2000;
const checksDir = (env = process.env) => path.join(env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), '.local', 'state'), 'delivery', 'checks');
const dirOf = (env) => path.join(checksDir(env), 'queue');

// when a process started, as text to compare, or null when it is not there (one that has ended and waits for its parent
// to read that, state Z, is not)
function startOf(pid) {
  if (fs.existsSync('/proc/self/stat')) {
    try { const f = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^[\s\S]*\) /, '').split(' '); return f[0] === 'Z' ? null : f[19]; } catch (err) { return null; }
  }
  const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 });
  if (!r.error) return String(r.stdout || '').trim() || null;
  try { process.kill(pid, 0); return 'running'; } catch (err) { return err.code === 'EPERM' ? 'running' : null; }
}

// the live tickets, oldest first; every other file is removed. Called with the queue's lock held.
function live(dir) {
  const out = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const file = path.join(dir, f);
    let t = null;
    try { t = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { t = null; }
    if (t && Number.isInteger(t.pid) && t.start && startOf(t.pid) === t.start) out.push({ ...t, file }); else fs.rmSync(file, { force: true });
  }
  return out.sort((a, b) => a.at - b.at || a.pid - b.pid);
}

const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Waits for this process's turn, saying its place and who holds it whenever that changes. Returns { release }. A queue
// that cannot be kept (a folder that cannot be written) is said, and the run goes ahead.
function take(what, { env = process.env, say = console.log, sleep = nap } = {}) {
  const dir = dirOf(env);
  const lock = path.join(dir, '.lock');
  const own = { pid: process.pid, start: startOf(process.pid), what };
  let mine = null;
  const release = () => { if (mine) fs.rmSync(mine, { force: true }); };
  // null when another holds the lock just now
  const locked = (fn) => { try { return withLock(lock, fn, { strict: true }); } catch (err) { if (/held by another writer/.test(err.message)) return null; throw err; } };
  const look = () => locked(() => {
    const all = live(dir);
    if (!all.some((t) => t.file === mine)) {
      // after every ticket there is, whatever the clock says
      const at = Math.max(Date.now(), ...all.map((t) => t.at + 1));
      mine = path.join(dir, `${at}-${own.pid}.json`);
      fs.writeFileSync(mine, JSON.stringify({ at, ...own }));
      all.push({ at, ...own, file: mine });
    }
    return { place: all.findIndex((t) => t.file === mine) + 1, holder: all[0] };
  });
  let said = '';
  for (;;) {
    let now;
    try { fs.mkdirSync(dir, { recursive: true }); now = look(); } catch (err) { say(`the queue of test runs cannot be kept (${err.message.split('\n')[0]}), so this run does not wait for others`); return { release() {} }; }
    if (now && now.place === 1) return { release };
    const line = now && `waiting for a turn: place ${now.place}, one whole test run at a time on this machine; now running: ${now.holder.what} (process ${now.holder.pid}, asked at ${new Date(now.holder.at).toISOString()})`;
    if (line && line !== said) { say(line); said = line; }
    sleep(EVERY_MS);
  }
}

module.exports = { take, startOf, live, dirOf, checksDir };

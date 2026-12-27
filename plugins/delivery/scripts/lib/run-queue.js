// scripts/lib/run-queue.js — one whole test run at a time on this host. A suite takes the machine for minutes, and two at
// once make each other slow enough to fail. Each run has a ticket file, <state>/delivery/checks/queue/<when>-<pid>.json,
// holding its process number and that process's start time; the oldest live one runs. A ticket whose process is gone, or
// whose number another process has now, is removed by whoever looks next, so a run that was killed holds nobody up: but
// only once its tests have ended too, which can go on without it. The runner of them (testing/run-tests.js) writes its
// own number and start time into the file the ticket names as `runner`, and counts for as long as the product gives its
// tests (`limit`): tests that hang after that hold nobody up.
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

// whether the process it names ({ pid, start }) is there still
const lives = (t) => Boolean(t && Number.isInteger(t.pid) && t.start && startOf(t.pid) === t.start);
const read = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { return null; } };
// the live runner a file names, by its number, or null; it wrote the file when it began
const runnerOf = (file, limit) => { const r = file ? read(file) : null; try { return lives(r) && Date.now() - fs.statSync(file).mtimeMs < limit ? r.pid : null; } catch (err) { return null; } };
// the process that keeps a ticket alive, its own or its runner, or null
const holderOf = (t) => (lives(t) ? t.pid : t ? runnerOf(t.runner, t.limit) : null);

// the live tickets, oldest first; every other file is removed. Called with the queue's lock held.
function live(dir) {
  const out = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const file = path.join(dir, f);
    const t = read(file);
    const pid = holderOf(t);
    if (pid) out.push({ ...t, pid, file }); else fs.rmSync(file, { force: true });
  }
  return out.sort((a, b) => a.at - b.at || a.pid - b.pid);
}

const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Waits for this process's turn, saying its place and who holds it whenever that changes. Returns { release }. A queue
// that cannot be kept (a folder that cannot be written, a full disk) throws with its reason, at once.
// runner: the file the run's own runner will write itself into; limit: how long the tests may take, in ms.
function take(what, { env = process.env, say = console.log, sleep = nap, runner, limit } = {}) {
  const dir = dirOf(env);
  const lock = path.join(dir, '.lock');
  const own = { pid: process.pid, start: startOf(process.pid), what, runner, limit };
  let mine = null;
  const release = () => { if (mine) fs.rmSync(mine, { force: true }); };
  // null when another holds the lock just now
  const locked = (fn) => {
    try { return withLock(lock, fn, { strict: true }); } catch (err) {
      if (!/held by another writer/.test(err.message)) throw err;
      if (err.cause && err.cause.code !== 'EEXIST') throw err.cause;
      fs.accessSync(dir, fs.constants.W_OK); // a lock left where nobody can remove it is held by nobody
      return null;
    }
  };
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
    try { fs.mkdirSync(dir, { recursive: true }); now = look(); } catch (err) { try { release(); } catch (e) { /* the first reason is the one to tell */ } throw err; }
    if (now && now.place === 1) return { release };
    const line = now && `waiting for a turn: place ${now.place}, one whole test run at a time on this machine; now running: ${now.holder.what} (process ${now.holder.pid}, asked at ${new Date(now.holder.at).toISOString()})`;
    if (line && line !== said) { say(line); said = line; }
    sleep(EVERY_MS);
  }
}

module.exports = { take, startOf, runnerOf, holderOf, live, dirOf, checksDir };

// scripts/lib/wake-stop.test.js — a wake that outlives its limits, or that nothing records, is stopped by the host job;
// one inside them is left alone.
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const WD = require('./watchdog.js');
const KICK = require('./kick.js');
const IB = require('./inbox.js');
const { registerInstance } = require('./roster.js');
const { harness } = require('../testing/role-harness.js');
const watchdog = require('../watchdog.js');

const T0 = '2026-11-02T22:00:00.000Z';
const later = (ms) => new Date(Date.parse(T0) + ms).toISOString();
const memStore = (h) => { const b = Object.values(h.db().issues); return { list: () => b, ready: () => b.filter((x) => x.status === 'open'), show: (id) => b.find((x) => x.id === id) || null }; };
// one run of the host job, with a message waiting for the Delivery Manager
function jobRun(h, now) {
  registerInstance(h.root, { instance: 'delivery-lead', session_id: 'sess-dl', host: 'pc', model: 'sonnet', role_dir: h.roleDir('delivery-lead'), now: later(-30 * 60e3) });
  IB.queue(h.root, { to: 'delivery-lead', from: 'builder-1', message: 'PR ready', at: T0 });
  const woke = [];
  const r = watchdog.main(['run'], { cwd: h.root, env: { ...process.env, DELIVERY_ROLE: '', BD_FAKE_STORE: h.store, PATH: `${path.join(__dirname, '..', 'testing')}${path.delimiter}${process.env.PATH}` }, now, live: [], bd: memStore(h), sweep: () => ({ removed: [], failed: [] }), revive: () => [], spawn: (bin, args, o) => { woke.push(o.env.DELIVERY_ROLE); return 999999999; } });
  return { out: r.out, woke };
}

// hjx.1.6.20.1: a hung wake, through the host job's run, both directions. Every time
// comes from the supervisor's own start (the kernel's clock), so the cases hold on a shifted clock.
function hungSupervisor(t) {
  if (!fs.existsSync('/proc/self/stat')) { t.skip('no /proc on this host'); return null; }
  // a supervisor that does not stop by itself within the test, with a child in a group of its own
  const sup = require('child_process').spawn(process.execPath, [path.join(__dirname, 'wake-run.js'), String(3600e3), process.execPath, '-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true });
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  const started = WD.procReads.startedMs(sup.pid);
  const kids = () => { try { return fs.readFileSync(`/proc/${sup.pid}/task/${sup.pid}/children`, 'utf8').trim().split(/\s+/).map(Number).filter(Boolean); } catch (e) { return []; } };
  const child = kids()[0] || null;
  const stop = () => { for (const p of [child, sup.pid]) { try { process.kill(-p, 'SIGKILL'); } catch (e) { /* gone */ } } };
  if (!Number.isFinite(started) || !child) { stop(); t.skip('the supervisor or its child cannot be read here'); return null; }
  return { sup, child, started, stop };
}
const gone = (pid, ms = 8000) => {
  const until = Date.now() + ms;
  for (;;) {
    let alive = true;
    try { process.kill(pid, 0); alive = !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${pid}/status`, 'utf8')); } catch (e) { alive = false; }
    if (!alive) return true;
    if (Date.now() > until) return false;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
};

test('a wake still running past its time limit plus the kill grace is ended, its group with it; its role is woken again in the same run', (t) => {
  const r = hungSupervisor(t);
  if (!r) return;
  try {
    const h = harness({});
    WD.log(h.root, { type: 'wake', at: new Date(r.started + 1000).toISOString(), instance: 'builder-2', pid: r.sup.pid });
    const now = new Date(r.started + (WD.WAKE_TIMEOUT_H * 3600e3 + WD.KILL_GRACE_MS) + 5 * 60e3).toISOString();
    registerInstance(h.root, { instance: 'builder-2', session_id: 'sess-b2', host: 'pc', model: 'sonnet', role_dir: h.roleDir('builder-2'), now: later(-9 * 3600e3) });
    IB.queue(h.root, { to: 'builder-2', from: 'delivery-lead', summary: 'x', message: 'for builder-2', at: T0 });
    const { out, woke } = jobRun(h, now);
    assert.match(out, new RegExp(`Stopped: builder-2's wake \\(pid ${r.sup.pid}, started .*\\) ran past its time limit plus the kill grace`), out);
    assert.deepEqual(woke.sort(), ['builder-2', 'delivery-lead'], 'its role is woken in the same run');
    assert.ok(WD.logRows(h.root).some((x) => x.type === 'wake-stopped' && x.pid === r.sup.pid), 'the stop is a row');
    assert.ok(gone(r.child), `its session's group ${r.child} is gone`);
    assert.ok(gone(r.sup.pid), `its supervisor ${r.sup.pid} is gone`);
  } finally { r.stop(); }
});

test('a stop that outlived the kill grace is finished with SIGKILL, once, only on targets still that wake\'s', () => {
  const stopAt = Date.parse(T0);
  const wakeAt = stopAt - 3 * 3600e3;
  const rows = [{ type: 'wake-stopped', at: T0, pid: 500, wake_at: new Date(wakeAt).toISOString(), instance: 'builder-2', signalled: [-601, 500] }];
  // what the system says of each pid: 500 the wake's supervisor, 601 its session's group leader, both
  // started before the stop
  const procOf = (over = {}) => ({
    exists: (pid) => pid === 500 || pid === 601,
    cmdline: (pid) => (pid === 500 ? 'node wake-run.js 7200000 claude' : 'claude -p'),
    startedMs: (pid) => (pid === 500 ? wakeAt - 1000 : wakeAt + 1000),
    ...over,
  });
  const run = (proc, now = stopAt + WD.KILL_GRACE_MS + 1000, r = rows) => {
    const sent = [];
    const kill = (p, sig) => { if (!(p === 500 || p === -601)) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' }); if (sig) sent.push(p); };
    const out = WD.finishStops(r, { now, kill, proc });
    return { out, sent };
  };
  assert.deepEqual(run(procOf(), stopAt + WD.KILL_GRACE_MS - 1000).out, [], 'inside the grace: not yet');
  assert.deepEqual(run(procOf()).sent, [-601, 500], 'the wake\'s own group and supervisor');
  // rv-208: a live target that started after the stop row is another program's: never killed
  const reusedGroup = run(procOf({ startedMs: (pid) => (pid === 500 ? wakeAt - 1000 : stopAt + 60e3) }));
  assert.deepEqual(reusedGroup.sent, [500], 'a group whose leader started after the stop is not that wake\'s');
  const reusedSup = run(procOf({ cmdline: (pid) => (pid === 500 ? 'node mcp-pdf-server --stdio' : 'claude -p'), startedMs: (pid) => (pid === 500 ? stopAt + 60e3 : wakeAt + 1000) }));
  assert.deepEqual(reusedSup.sent, [-601], 'a supervisor pid now another program is not killed');
  // a later wake's supervisor on the same pid is that later wake's, not this one's: judged by the row time
  const laterWake = run(procOf({ startedMs: (pid) => (pid === 500 ? stopAt + 60e3 : wakeAt + 1000) }));
  assert.deepEqual(laterWake.sent, [-601], 'a supervisor that started after this wake\'s row is another wake');
  // an old row (a host restart since): skipped whole, whatever answers
  assert.deepEqual(run(procOf(), stopAt + WD.KILL_GRACE_MS + WD.FINISH_WINDOW_MS + 60e3).out, [], 'past the window: never');
  // once: a wake-killed row for this wake ends it; one for an earlier wake on the same pid does not
  assert.deepEqual(run(procOf(), undefined, [...rows, { type: 'wake-killed', at: T0, pid: 500, wake_at: rows[0].wake_at }]).out, []);
  assert.deepEqual(run(procOf(), undefined, [...rows, { type: 'wake-killed', at: T0, pid: 500, wake_at: '2026-10-01T00:00:00.000Z' }]).sent, [-601, 500]);
});

test('through the run: a stopped wake\'s session that ignores SIGTERM is killed once the grace has passed', (t) => {
  if (!fs.existsSync('/proc/self/stat')) { t.skip('no /proc on this host'); return; }
  // a session, in a group of its own, that ignores SIGTERM: an old supervisor would leave it orphaned
  const s1 = require('child_process').spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: 'ignore', detached: true });
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  try {
    const h = harness({});
    process.kill(-s1.pid, 'SIGTERM');
    assert.ok(!gone(s1.pid, 300), 'it shrugs off SIGTERM');
    const now = new Date(Date.now() + WD.KILL_GRACE_MS + 5000).toISOString();
    WD.log(h.root, { type: 'wake-stopped', at: new Date(Date.now()).toISOString(), pid: 999999997, instance: 'builder-2', signalled: [-s1.pid] });
    const out = jobRun(h, now).out;
    assert.match(out, new RegExp(`Killed: builder-2's stopped wake \\(pid 999999997\\) outlived the kill grace \\(-${s1.pid}\\)`), out);
    assert.ok(gone(s1.pid), 'its group is gone');
    assert.ok(WD.logRows(h.root).some((x) => x.type === 'wake-killed' && x.pid === 999999997));
  } finally { try { process.kill(-s1.pid, 'SIGKILL'); } catch (e) { /* gone */ } }
});

test('stopping a wake signals its session group and its supervisor', () => {
  const sent = [];
  WD.stopWake(500, { kill: (p, sig) => sent.push([p, sig]), children: () => [601, 602] });
  assert.deepEqual(sent, [[-601, 'SIGTERM'], [-602, 'SIGTERM'], [500, 'SIGTERM']]);
  // the other direction: a group already gone does not stop the supervisor's signal
  const sent2 = [];
  WD.stopWake(500, { kill: (p, sig) => { if (p < 0) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' }); sent2.push([p, sig]); }, children: () => [601] });
  assert.deepEqual(sent2, [[500, 'SIGTERM']]);
});

test('a supervisor given SIGTERM stops its whole group before it exits', (t) => {
  const r = hungSupervisor(t);
  if (!r) return;
  try {
    process.kill(r.sup.pid, 'SIGTERM');
    assert.ok(gone(r.child), `the session group ${r.child} is stopped by its supervisor`);
    assert.ok(gone(r.sup.pid), 'and the supervisor exits');
  } finally { r.stop(); }
});

test('a wake inside its time limit is not ended; the other roles are woken meanwhile', (t) => {
  const r = hungSupervisor(t);
  if (!r) return;
  try {
    const h = harness({});
    WD.log(h.root, { type: 'wake', at: new Date(r.started + 1000).toISOString(), instance: 'builder-2', pid: r.sup.pid });
    const now = new Date(r.started + 3600e3).toISOString();
    const run = jobRun(h, now);
    assert.doesNotMatch(run.out, /Stopped:/);
    assert.deepEqual(run.woke, ['delivery-lead']);
    assert.ok(!gone(r.sup.pid, 300), 'the wake runs on');
  } finally { r.stop(); }
});

test('through the run: a live pid holds its role only when it is that wake\'s, by the time of its row', (t) => {
  const r = hungSupervisor(t);
  if (!r) return;
  try {
    // the row is from long before this process began: the pid was given to another; then the wake it is
    for (const [at, woken] of [[r.started - 3 * 3600e3, true], [r.started + 1000, false]]) {
      const h = harness({});
      WD.log(h.root, { type: 'wake', at: new Date(at).toISOString(), instance: 'builder-2', pid: r.sup.pid });
      registerInstance(h.root, { instance: 'builder-2', session_id: 'sess-b2', host: 'pc', model: 'sonnet', role_dir: h.roleDir('builder-2'), now: later(-9 * 3600e3) });
      IB.queue(h.root, { to: 'builder-2', from: 'delivery-lead', summary: 'x', message: 'for builder-2', at: T0 });
      const { out, woke } = jobRun(h, new Date(r.started + 5000).toISOString());
      assert.equal(woke.includes('builder-2'), woken, out);
      assert.doesNotMatch(out, /Stopped:/);
    }
    assert.ok(!gone(r.sup.pid, 300));
  } finally { r.stop(); }
});

test('a wake whose row cannot be written is stopped, never left running untracked; with its row it runs', (t) => {
  if (process.getuid && process.getuid() === 0) { t.skip('a read-only file does not stop root'); return; }
  const run = (h, stops) => {
    const woke = [];
    const out = watchdog.main(['run'], { cwd: h.root, env: { ...process.env, DELIVERY_ROLE: '', BD_FAKE_STORE: h.store, PATH: `${path.join(__dirname, '..', 'testing')}${path.delimiter}${process.env.PATH}` }, now: later(60e3), live: [], bd: memStore(h), sweep: () => ({ removed: [], failed: [] }), revive: () => [],
      spawn: (bin, args, o) => { woke.push(o.env.DELIVERY_ROLE); return 777001; }, stopWake: (pid) => { stops.push(pid); return []; } }).out;
    return { out, woke };
  };
  const setup = () => {
    const h = harness({});
    registerInstance(h.root, { instance: 'builder-1', session_id: 'sess-b1', host: 'pc', model: 'sonnet', role_dir: h.roleDir('builder-1'), now: later(-9 * 3600e3) });
    IB.queue(h.root, { to: 'builder-1', from: 'delivery-lead', summary: 'x', message: 'for builder-1', at: T0 });
    WD.log(h.root, { type: 'note', at: T0 });
    KICK.take(h.root);
    return h;
  };
  const h = setup();
  const file = path.join(h.root, WD.REL, 'wakes.ndjson');
  fs.chmodSync(file, 0o444);
  const stops = [];
  try {
    const r = run(h, stops);
    assert.deepEqual(r.woke, ['builder-1'], 'the wake was spawned');
    assert.deepEqual(stops, [777001], 'and stopped, since nothing records it');
    assert.match(r.out, /Not woken: builder-1: its wake \(pid 777001\) started, but its row could not be written .*so it was stopped/, r.out);
    assert.doesNotMatch(r.out, /Woke builder-1/, 'a stopped wake is not reported woken');
    assert.equal((IB.pending(h.root).find((m) => m.to === 'builder-1') || { entries: [] }).entries.length, 1, 'its message stays pending for the next run');
  } finally { fs.chmodSync(file, 0o644); }
  // the other direction: the row is written and the wake runs
  const h2 = setup();
  const stops2 = [];
  const r2 = run(h2, stops2);
  assert.deepEqual(stops2, []);
  assert.ok(WD.logRows(h2.root).some((x) => x.type === 'wake' && x.pid === 777001));
});

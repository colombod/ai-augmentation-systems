// scripts/goal-stop.test.js — goal.js stop: the owner's recorded words stop the team without a click.
// Real operator records (testing/goal-fixture.js); every process, systemd and session call is a fake.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const goal = require('./goal.js');
const Goal = require('./lib/goal.js');
const TR = require('./lib/team-revive.js');
const WD = require('./lib/watchdog.js');
const { goalProject } = require('./testing/goal-fixture.js');

const COS = { roleId: 'chief-of-staff', instance: 'chief-of-staff' };
const BUILDER = { roleId: 'builder', instance: 'builder-1' };
const dirOf = (t, instance) => path.join(t.root, '..', 'x-team', instance);
const session = (t, instance, pid, status = 'idle') => ({ sessionId: `sess-${instance}`, cwd: dirOf(t, instance), name: `${instance}@x`, status, pid });

// the owner says `words`; the record cites that input, as operator.js record does
// (a bare short word such as "stop" is only recordable beside the question it answers: operator.js ask first)
const ordered = (t, words) => (words.length < 12 ? t.decide(t.say(words), words, null, [t.ask('pause', 'stopped').q]) : t.decide(t.say(words), words, null));

// a machine of fakes: two role sessions (the caller's and the product manager's under a Remote Control server),
// one wake in flight; stopping removes what was stopped from the list the next read gives
function machine(t, { stopFails = false, units = {} } = {}) {
  const m = { live: [session(t, 'chief-of-staff', 4000), session(t, 'product-manager', 4001)], stopped: [], units: [], wakes: [], systemctl: [], calls: 0 };
  m.deps = {
    env: { DELIVERY_HOST: 'pc' },
    live: () => { m.calls++; return m.live.slice(); },
    ancestors: new Set([4000]),
    serverOf: (pid) => (pid === 4001 ? { pid: 5000, self: false } : null),
    stop: (server, pid) => { m.stopped.push([server, pid]); if (stopFails) return false; m.live = m.live.filter((s) => s.pid !== pid); return true; },
    exec: (c, a) => { m.systemctl.push([c, ...a]); m.live = m.live.filter((s) => !(units[a[2]] && units[a[2]].includes(s.pid))); },
    unitOf: (dir) => units.byDir && units.byDir[dir] || null,
    wakeRows: () => [{ type: 'wake', pid: 6001, at: new Date().toISOString(), instance: 'product-manager' }, { type: 'wake', pid: 6002, at: new Date().toISOString(), instance: 'chief-of-staff' }],
    wakeAlive: () => true,
    stopWake: (pid) => { m.wakes.push(pid); return [pid]; },
  };
  return m;
}
const run = (t, argv, deps, who = COS) => goal.main(['stop', ...argv], { who: { root: t.root, ...who }, stopDeps: deps });
const untouched = (t) => assert.deepEqual(Goal.read(t.root).fields, {});

test('stop: words that do not ask for a stop, or negate it, or are not the owner\'s, write nothing and stop nothing', () => {
  const t = project();
  for (const words of ['do not stop', "don't stop the team", 'never pause anything', 'keep going with the work', 'stop everything if the build is red', 'no longer stop the builders']) {
    const m = machine(t);
    const r = run(t, ['--owner-record', ordered(t, words)], m.deps);
    assert.equal(r.code, 1, words);
    assert.match(r.out, /refused/, words);
    assert.match(r.out, /Nothing was written or stopped/);
    assert.deepEqual([m.stopped, m.wakes, m.systemctl, m.calls], [[], [], [], 0], words);
    untouched(t);
  }
  // a question the store would not record, read from a record all the same
  const asks = (quote) => () => ({ ok: true, chain: [{ kind: 'decision', quote }, { kind: 'input', source: 'human', text: quote }] });
  assert.match(run(t, ['--owner-record', 'dec-x-000001'], { ...machine(t).deps, verifyRecord: asks('should we stop everything?') }).out, /question or a condition/);
  // an id that does not verify, and a record resting on an agent's message
  const m = machine(t);
  assert.equal(run(t, ['--owner-record', 'dec-chief-of-staff-999999'], m.deps).code, 1);
  const id = ordered(t, 'stop everything');
  const agent = (root, rec) => ({ ok: true, chain: [{ kind: 'decision', quote: 'stop everything' }, { kind: 'input', source: 'agent', text: 'stop everything' }] });
  const r = run(t, ['--owner-record', id], { ...m.deps, verifyRecord: agent });
  assert.equal(r.code, 1);
  assert.match(r.out, /rests on a agent message, not the owner's words/);
  // no --record-project and a record in another store: the id is only unique within its store
  assert.equal(run(t, ['--owner-record', id, '--record-project', path.join(t.root, 'nowhere')], m.deps).code, 1);
  // a role that is not the Chief of Staff or the host manager
  assert.match(run(t, ['--owner-record', id], m.deps, BUILDER).out, /Chief of Staff or the host manager/);
  untouched(t);
  assert.deepEqual([m.stopped, m.wakes, m.calls], [[], [], 0]);
});

function project() {
  const t = goalProject();
  // a team of three on this host, the Chief of Staff and the product manager among them
  const f = path.join(t.root, '.delivery', 'team', 'team.json');
  fs.writeFileSync(f, JSON.stringify({ project: 'x', prefix: 'x', bd_host: 'pc', roles: [{ id: 'chief-of-staff', brief: 'delivery/chief-of-staff', host: 'pc', model: 'opus' }, { id: 'product-manager', brief: 'delivery/product-manager', host: 'pc', model: 'opus' }] }));
  return t;
}

test('stop: stop, stop everything, pause the team and halt each set the pause with no click; resuming still needs the question box', () => {
  for (const [words, value] of [['stop everything', 'stopped'], ['stop', 'stopped'], ['Pause the team', 'paused'], ['halt', 'stopped'], ['Please stop all work now', 'stopped']]) {
    const t = project();
    const id = ordered(t, words);
    const m = machine(t);
    const r = run(t, ['--owner-record', id], m.deps);
    assert.equal(r.code, 0, `${words}: ${r.out}`);
    assert.match(r.out, new RegExp(`-> ${value}`));
    const p = Goal.activePause(t.root, { warn: false });
    assert.equal(p.paused, true, words);
    assert.equal(p.by, id);
    assert.equal(Goal.value(t.root, 'pause', { warn: false }), value);
    // the owner's typed words to resume are not the Yes/No box: the pause stays
    const back = t.decide(t.say('resume the team'), 'resume the team', 'goal:pause=off');
    assert.equal(Goal.set({ root: t.root, who: { root: t.root, ...COS }, field: 'pause', value: 'off', record: back }).ok, false);
    assert.equal(Goal.activePause(t.root, { warn: false }).paused, true);
    // and the Yes in the box lifts it, as before
    assert.equal(Goal.set({ root: t.root, who: { root: t.root, ...COS }, field: 'pause', value: 'off', record: t.confirmAsk('pause', 'off') }).ok, true);
    assert.equal(Goal.activePause(t.root, { warn: false }).paused, false);
  }
});

test('stop: running role sessions are stopped, the caller is kept, wakes are ended, and the report says what', () => {
  const t = project();
  const m = machine(t);
  const r = run(t, ['--owner-record', ordered(t, 'stop everything')], m.deps);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(m.stopped, [[5000, 4001]], 'the product manager\'s Remote Control server and session');
  assert.deepEqual(m.wakes, [6001], 'its wake; the caller\'s own wake is kept');
  assert.match(r.out, /stopped product-manager \(product-manager@x\) \(Remote Control server pid 5000\)/);
  assert.match(r.out, /stopped the wake of product-manager \(pid 6001\)/);
  assert.match(r.out, /kept chief-of-staff \(chief-of-staff@x\): it is this session/);
  assert.match(r.out, /Everything asked for is stopped\./);
  assert.deepEqual(m.live.map((s) => s.pid), [4000]);
  // a second run of the same words is the same stop: nothing new written, nothing left to stop
  const again = run(t, ['--owner-record', Goal.read(t.root).fields.pause.record], m.deps);
  assert.equal(again.code, 0, again.out);
  assert.match(again.out, /\(already\)/);
});

test('stop: --include-self stops the caller last, through its unit when a unit the plugin wrote serves it, saying so first', () => {
  const t = project();
  const unit = 'delivery-role-chief-of-staff-x.service';
  const m = machine(t, { units: { [unit]: [4000], byDir: { [dirOf(t, 'chief-of-staff')]: { unit, written: true, own: [unit], hand: [] } } } });
  const said = [];
  const r = run(t, ['--owner-record', ordered(t, 'pause the team'), '--include-self'], { ...m.deps, say: (l) => said.push(l.join('\n')) });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(m.systemctl, [['systemctl', '--user', 'stop', unit]]);
  assert.deepEqual(m.stopped, [[5000, 4001]]);
  assert.match(said.join(''), /stopping chief-of-staff .* this session, now/);
  assert.match(said.join(''), /stopped product-manager/, 'what was stopped is said before the caller goes');
  assert.deepEqual(m.live, []);
});

test('stop: anything asked for that still runs is named and the exit is non-zero; the pause stays written', () => {
  const t = project();
  // a server that will not stop
  let m = machine(t, { stopFails: true });
  let r = run(t, ['--owner-record', ordered(t, 'stop everything')], m.deps);
  assert.equal(r.code, 1);
  assert.match(r.out, /COULD NOT STOP .*product-manager.*did not stop \(pid 5000\)/);
  assert.match(r.out, /NOT everything is stopped/);
  assert.equal(Goal.activePause(t.root, { warn: false }).paused, true);
  // a unit the plugin did not write is named with its fix and never touched
  m = machine(t, { units: { byDir: { [dirOf(t, 'product-manager')]: { unit: 'mine.service', written: false, own: [], hand: ['mine.service'] } } } });
  r = run(t, ['--owner-record', Goal.read(t.root).fields.pause.record], m.deps);
  assert.equal(r.code, 1);
  assert.match(r.out, /mine\.service, a unit the plugin did not write and never changes/);
  assert.deepEqual([m.stopped, m.systemctl], [[], []]);
  // sessions that cannot be listed: not known, so not claimed
  m = machine(t);
  r = run(t, ['--owner-record', Goal.read(t.root).fields.pause.record], { ...m.deps, live: () => null });
  assert.equal(r.code, 1);
  assert.match(r.out, /could not be listed/);
  // listed once, still listed after the stop: still running
  m = machine(t);
  m.deps.stop = () => true;
  r = run(t, ['--owner-record', Goal.read(t.root).fields.pause.record], m.deps);
  assert.equal(r.code, 1);
  assert.match(r.out, /product-manager .*still running after the stop/);
});

test('stop: --all-products needs words that say everything, then pauses and stops each product, the record living in one store', () => {
  const a = project();
  const b = project();
  const mA = machine(a);
  const bad = run(a, ['--owner-record', ordered(a, 'pause the team'), '--all-products'], { ...mA.deps, roots: [a.root, b.root] });
  assert.equal(bad.code, 1);
  assert.match(bad.out, /do not say everything/);
  assert.deepEqual([Goal.activePause(a.root, { warn: false }).paused, Goal.activePause(b.root, { warn: false }).paused], [false, false]);
  const id = ordered(a, 'stop everything');
  const stoppedIn = [];
  const live = { [a.root]: [session(a, 'product-manager', 4001)], [b.root]: [{ ...session(b, 'product-manager', 4101) }] };
  const deps = { ...mA.deps, roots: [a.root, b.root], ancestors: new Set(), live: () => Object.values(live).flat(), serverOf: (pid) => ({ pid: pid + 1000, self: false }),
    stop: (srv, pid) => { stoppedIn.push(pid); for (const k of Object.keys(live)) live[k] = live[k].filter((s) => s.pid !== pid); return true; }, wakeRows: () => [] };
  const r = run(a, ['--owner-record', id, '--all-products'], deps);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(stoppedIn.sort(), [4001, 4101]);
  // b's own store holds no such record, yet its pause verifies against the store the entry names
  assert.equal(Goal.activePause(b.root, { warn: false }).paused, true);
  assert.equal(Goal.activePause(b.root, { warn: false }).by, id);
  // a pause entry naming a store whose record no longer asks to stop is ignored
  const g = Goal.read(b.root);
  g.fields.pause.store = path.join(b.root, 'elsewhere');
  fs.writeFileSync(path.join(b.root, '.delivery', 'goal.json'), JSON.stringify(g));
  assert.equal(Goal.activePause(b.root, { warn: false }).paused, false);
});

test('stop: while the pause holds, the start pass, its restarts and the watchdog\'s wakes all stand down', () => {
  const t = project();
  assert.equal(run(t, ['--owner-record', ordered(t, 'stop everything')], machine(t).deps).code, 0);
  const team = require('./lib/manifest.js').loadManifest(t.root).team;
  const facts = require('./team-revive.js').gather(t.root, team, { env: { DELIVERY_HOST: 'pc' }, bd: { list: () => [{ id: 'x-1' }] }, prs: [], live: [], alive: () => false, installed: '1.0.0', hostname: 'pc', home: t.root, configDir: path.join(t.root, 'cfg') });
  assert.equal(facts.paused, true);
  const a = TR.assess(facts);
  assert.equal(a.paused, true);
  assert.deepEqual([a.go, a.restart, a.inFlight], [false, false, true], 'work is in flight and roles are missing, and still nothing starts');
  const res = WD.stalls({ pause: Goal.activePause(t.root, { warn: false }), beads: [{ id: 'x-1', status: 'in_progress', assignee: 'product-manager', updated_at: '2020-01-01T00:00:00Z' }], now: '2026-01-01T00:00:00Z' });
  assert.deepEqual([res.paused, res.stalls], [Goal.activePause(t.root, { warn: false }).by, []]);
});

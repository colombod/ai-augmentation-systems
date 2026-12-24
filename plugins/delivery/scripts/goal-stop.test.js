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
const dirOf = (t, instance) => path.join(t.root, '..', `${JSON.parse(fs.readFileSync(path.join(t.root, '.delivery', 'team', 'team.json'), 'utf8')).project}-team`, instance);
const session = (t, instance, pid, status = 'idle') => ({ sessionId: `sess-${instance}`, cwd: dirOf(t, instance), name: `${instance}@x`, status, pid });

// the owner says `words`; the record cites that input, as operator.js record does
// the record carries the one marker a bare short quote needs: statement "stop"
const ordered = (t, words, o) => require('./lib/operator-records.js').recordDecision({ projectRoot: t.root, cite: t.say(words, o), quote: words, statement: 'stop', scope: { beads: [], labels: [], initiatives: [] }, by: COS_BY }).id;
const COS_BY = require('./testing/goal-fixture.js').COS;

// a machine of fakes: two role sessions (the caller's and the product manager's under a Remote Control server),
// one wake in flight; stopping removes what was stopped from the list the next read gives
function machine(t, { stopFails = false, units = {} } = {}) {
  const m = { live: [session(t, 'chief-of-staff', 4000), session(t, 'product-manager', 4001)], stopped: [], units: [], wakes: [], systemctl: [], calls: 0, downUnits: new Set() };
  m.deps = {
    env: { DELIVERY_HOST: 'pc' },
    live: () => { m.calls++; return m.live.slice(); },
    ancestors: new Set([4000]),
    serverOf: (pid) => (pid === 4001 ? { pid: 5000, self: false } : null),
    stop: (server, pid) => { m.stopped.push([server, pid]); if (stopFails) return false; m.live = m.live.filter((s) => s.pid !== pid); return true; },
    settleMs: 0,
    gitShow: (root) => fs.readFileSync(path.join(root, '.delivery', 'team', 'team.json'), 'utf8'),
    exec: (c, a) => {
      m.systemctl.push([c, ...a]);
      if (a[1] === 'is-active') { if (m.downUnits.has(a[2])) throw Object.assign(new Error('inactive'), { status: 3 }); return 'active\n'; }
      if (a[1] === 'stop') { m.downUnits.add(a[2]); m.live = m.live.filter((s) => !(units[a[2]] && units[a[2]].includes(s.pid))); }
    },
    unitOf: (dir) => units.byDir && units.byDir[dir] || null,
    wakeRows: () => [{ type: 'wake', pid: 6001, at: new Date().toISOString(), instance: 'product-manager' }, { type: 'wake', pid: 6002, at: new Date().toISOString(), instance: 'chief-of-staff' }],
    wakeAlive: (r) => !m.wakes.includes(r.pid),
    stopWake: (pid) => { m.wakes.push(pid); return [pid]; },
  };
  return m;
}
const run = (t, argv, deps, who = COS) => goal.main(['stop', ...argv], { who: { root: t.root, ...who }, stopDeps: deps });
const untouched = (t) => assert.deepEqual(Goal.read(t.root).fields, {});

test('stop: words that plainly say not to stop bring the box; words that are not the owner\'s, write nothing and stop nothing', () => {
  const t = project();
  for (const words of ['do not stop', "don't stop the team", 'never pause anything', "I don't want you to stop", 'No, go on']) {
    const m = machine(t);
    const r = run(t, ['--owner-record', ordered(t, words)], m.deps);
    assert.equal(r.code, 1, words);
    assert.match(r.out, /refused: .* say not to stop\. Ask the owner now with AskUserQuestion and exactly this input.*"You wrote: /, words);
    assert.match(r.out, /Nothing was written or stopped/);
    assert.deepEqual([m.stopped, m.wakes, m.systemctl, m.calls], [[], [], [], 0], words);
    untouched(t);
  }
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
  fs.writeFileSync(f, JSON.stringify({ project: `p-${path.basename(t.root)}`, prefix: 'x', bd_host: 'pc', roles: [{ id: 'chief-of-staff', brief: 'delivery/chief-of-staff', host: 'pc', model: 'opus' }, { id: 'product-manager', brief: 'delivery/product-manager', host: 'pc', model: 'opus' }] }));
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
  assert.match(r.out, /kept chief-of-staff: it is this session/);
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
  assert.deepEqual(m.systemctl.filter((c) => c[2] === 'stop'), [['systemctl', '--user', 'stop', unit]]);
  assert.deepEqual(m.stopped, [[5000, 4001]]);
  assert.match(said.join(''), /stopping chief-of-staff, this session, now/);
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
  assert.deepEqual([m.stopped, m.systemctl.filter((c) => c[2] === 'stop')], [[], []]);
  // sessions that cannot be listed: not known, so not claimed
  m = machine(t);
  r = run(t, ['--owner-record', Goal.read(t.root).fields.pause.record], { ...m.deps, live: () => null });
  assert.equal(r.code, 1);
  assert.match(r.out, /could not list them/);
  // listed once, still listed after the stop: still running
  m = machine(t);
  m.deps.stop = () => true;
  r = run(t, ['--owner-record', Goal.read(t.root).fields.pause.record], m.deps);
  assert.equal(r.code, 1);
  assert.match(r.out, /product-manager .*still running after the stop/);
});

test('stop: --all-products pauses and stops each product, the record living in one store', () => {
  const a = project();
  const b = project();
  const mA = machine(a);
  const id = ordered(a, 'shut the whole lot down');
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
  // the project that holds the record is gone: the pause holds
  const g = Goal.read(b.root);
  g.fields.pause.store = path.join(b.root, 'elsewhere');
  fs.writeFileSync(path.join(b.root, '.delivery', 'goal.json'), JSON.stringify(g));
  assert.equal(Goal.activePause(b.root, { warn: false }).paused, true);
});

test('stop: while the pause holds, the start pass, its restarts and the watchdog\'s wakes all stand down', () => {
  const t = project();
  assert.equal(run(t, ['--owner-record', ordered(t, 'stop everything')], machine(t).deps).code, 0);
  const team = require('./lib/manifest.js').loadManifest(t.root).team;
  const facts = require('./team-revive.js').gather(t.root, team, { env: { DELIVERY_HOST: 'pc' }, bd: { list: () => [{ id: 'x-1' }] }, prs: [], live: [], alive: () => false, installed: '1.0.0', hostname: 'pc', home: t.root, configDir: path.join(t.root, 'cfg') });
  assert.equal(facts.paused, true);
  const a = TR.assess(facts);
  assert.equal(a.paused, true);
  assert.deepEqual([a.go, a.inFlight], [false, true], 'work is in flight and roles are missing, and still nothing starts');
  // 0.65.24: the pause holds every restart but one of a session already running and idle on an older plugin through
  // the plugin's own unit (team-revive.test.js); nothing runs here, so there is nothing to restart
  assert.deepEqual(a.stale.filter((i) => !i.stale.held && !i.stale.skip), []);
  const res = WD.stalls({ pause: Goal.activePause(t.root, { warn: false }), beads: [{ id: 'x-1', status: 'in_progress', assignee: 'product-manager', updated_at: '2020-01-01T00:00:00Z' }], now: '2026-01-01T00:00:00Z' });
  assert.deepEqual([res.paused, res.stalls], [Goal.activePause(t.root, { warn: false }).by, []]);
});

// ---- the second round: the phrase table, served products, units, hosts, replay ----
const OW = require('./lib/owner-words.js');
const HM = require('./host-manager.js');
const verifyAs = (quote, ts = new Date().toISOString()) => () => ({ ok: true, chain: [{ kind: 'decision', quote, statement: 'stop' }, { kind: 'input', source: 'human', text: quote, ts }] });
const emptyStore = () => { const d = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ow-')); fs.mkdirSync(path.join(d, '.delivery')); return d; };

test('stop: the role reads the words, so an order is carried out whatever they are, in any language, and the owner is told why in the last line', () => {
  for (const words of ['pause the team until tomorrow', 'shut it all down', "hold off on everything until i'm back", 'tell the builders to stop', 'no more work tonight', 'stp everything now', 'stop until the build is green',
    'can everyone stop?', 'stop. dont touch anything', 'do not start anything new until tomorrow', 'why did you not stop, stop now', 'abort', 'ferma tutto', '全部停下来']) {
    const t = project();
    const r = run(t, ['--owner-record', ordered(t, words)], machine(t).deps);
    assert.equal(r.code, 0, `${words}: ${r.out}`);
    assert.ok(r.out.split('\n').pop().startsWith(`The team is ${/pause/.test(words) ? 'paused' : 'stopped'} because you wrote "${words}". To resume, `), r.out);
    assert.equal(Goal.activePause(t.root, { warn: false }).paused, true, words);
  }
  // only a decision record
  for (const id of ['ans-a-000001', 'rev-a-000001', 'in-pc-000001']) assert.match(OW.stopRecordFor(id, emptyStore(), { verifyRecord: verifyAs('stop') }).why, /not an owner decision record/);
});

test('stop: words older than an hour bring the box, and the Yes in it stops the team', () => {
  const t = project();
  const m = machine(t);
  const r = run(t, ['--owner-record', ordered(t, 'stop everything', { laterMin: -90 })], m.deps);
  assert.equal(r.code, 1);
  assert.match(r.out, /older than 60 minutes\. Ask the owner now with AskUserQuestion/);
  untouched(t);
  const q = JSON.parse(OW.stopBox('stop everything')).questions[0];
  assert.ok(r.out.includes(JSON.stringify(q)));
  const by = (label) => require('./lib/operator-records.js').recordDecision({ projectRoot: t.root, cite: t.askUser(q.question, label, { options: q.options.map((o) => o.label) }), quote: label, statement: 'stop', scope: {}, by: COS_BY }).id;
  assert.equal(run(t, ['--owner-record', by('No, go on')], m.deps).code, 1);
  assert.equal(run(t, ['--owner-record', by('Yes, stop the team now')], m.deps).code, 0);
});

test('resume: a Yes lifts only what was said before it; a newer stop holds, here and in a product this project serves', () => {
  const home = project();
  const served = product(home);
  const deps = machine(home).deps;
  const P = ['--project', served.root];
  const order = (cite, quote) => require('./lib/operator-records.js').recordDecision({ projectRoot: home.root, cite, quote, statement: 'stop', scope: {}, by: COS_BY }).id;
  for (const [t, argv] of [[home, []], [served, P]]) {
    const stop = (words) => run(home, ['--owner-record', ordered(home, words), ...argv], deps);
    const set = (id) => at(home, ['set', 'pause', 'off', '--record', id, ...argv], deps);
    stop('stop everything here');
    // the stop said after the Yes and carried out before it: it holds, also when an older one was carried out last
    const old = home.say('stop, I said');
    const yes = argv.length ? yesTo(home, P, deps) : home.confirmAsk('pause', 'off');
    const again = ordered(home, 'no, stop it again');
    assert.equal(run(home, ['--owner-record', again, ...argv], deps).code, 0);
    assert.equal(run(home, ['--owner-record', order(old, 'stop, I said'), ...argv], deps).code, 0);
    assert.match(set(yes).out, new RegExp(`stopped the team in ${again} after the Yes in ${yes}, and the newer word holds`));
    assert.equal(pausedAt(t), true);
    // said before the Yes and carried out after it was given: the Yes is the newer word
    const early = home.say('stop once more');
    const yes2 = argv.length ? yesTo(home, P, deps) : home.confirmAsk('pause', 'off');
    assert.equal(run(home, ['--owner-record', order(early, 'stop once more'), ...argv], deps).code, 0);
    assert.equal(set(yes2).code, 0);
    assert.equal(pausedAt(t), false);
  }
});

test('stop words: a bare "Stop" typed by the owner records and works with no question beside it; other bare words still need one', () => {
  const t = project();
  for (const w of ['Stop', 'halt', 'pause', 'stop now']) assert.doesNotThrow(() => ordered(t, w), w);
  assert.throws(() => t.decide(t.say('no'), 'no', null), /shorter than/, 'with any other statement');
  const r = run(t, ['--owner-record', ordered(t, 'stop')], machine(t).deps);
  assert.equal(r.code, 0, r.out);
  assert.equal(Goal.activePause(t.root, { warn: false }).paused, true);
});

test('stop: an old order does not stop a team today (the cited input must be within 60 minutes), and a held pause does not lapse with age', () => {
  const t = project();
  const m = machine(t);
  const old = run(t, ['--owner-record', ordered(t, 'stop everything', { laterMin: -180 })], m.deps);
  assert.equal(old.code, 1);
  assert.match(old.out, /older than 60 minutes/);
  untouched(t);
  assert.deepEqual([m.stopped, m.wakes, m.systemctl], [[], [], []]);
  // fresh words set it; two hours on (a clock that moved) it still holds
  assert.equal(run(t, ['--owner-record', ordered(t, 'stop everything')], m.deps).code, 0);
  assert.equal(Goal.activePause(t.root, { warn: false }).paused, true);
  assert.equal(OW.stopRecordFor(Goal.read(t.root).fields.pause.record, t.root).ok, true, 'read again without the age rule');
});

test('stop: a hand-written entry cannot resume, and one that is not a stop is ignored', () => {
  const t = project();
  const id = ordered(t, 'stop everything');
  assert.equal(run(t, ['--owner-record', id], machine(t).deps).code, 0);
  const g = Goal.read(t.root);
  const forged = { ...g.fields.pause, value: 'off', at: new Date(Date.now() + 1000).toISOString() };
  g.fields.pause = forged;
  g.history.push({ field: 'pause', ...forged });
  fs.writeFileSync(path.join(t.root, '.delivery', 'goal.json'), JSON.stringify(g));
  assert.equal(Goal.activePause(t.root, { warn: false }).paused, true);
});

// a product a Chief of Staff serves: its own chief-of-staff role is retired and names the project that serves it
function product(home, { servedBy = home.root, withCos = false } = {}) {
  const t = project();
  const f = path.join(t.root, '.delivery', 'team', 'team.json');
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (!withCos) j.roles = j.roles.map((r) => (r.id === 'chief-of-staff' ? { ...r, retired: true, ...(servedBy ? { served_by: servedBy } : {}) } : r));
  fs.writeFileSync(f, JSON.stringify(j));
  return t;
}

test('stop: the Chief of Staff stops a product it serves with --project, applies to its own project with none, and refuses a product it does not serve', () => {
  const home = project();
  const served = product(home);
  const other = product(home, { servedBy: null, withCos: true });
  const foreign = product(home, { servedBy: path.join(home.root, 'elsewhere') });
  const live = [session(served, 'product-manager', 4201)];
  const mk = () => ({ ...machine(home).deps, ancestors: new Set(), live: () => live.slice(), stop: (srv, pid) => { live.splice(live.findIndex((s) => s.pid === pid), 1); return true; }, wakeRows: () => [], serverOf: (pid) => ({ pid: pid + 1000, self: false }) });
  const id = ordered(home, 'stop everything now');
  // not served: refused, nothing written anywhere
  for (const p of [other, foreign]) {
    const r = run(home, ['--owner-record', id, '--project', p.root], mk());
    assert.equal(r.code, 1);
    assert.match(r.out, /is not a product .* serves/);
    untouched(p);
  }
  untouched(home);
  assert.match(run(home, ['--owner-record', id, '--project', other.root], mk()).out, /names no served_by/);
  assert.match(run(home, ['--owner-record', id, '--project', foreign.root], mk()).out, /is served by .*elsewhere/);
  // served: that product alone is stopped, and the home project is not
  const r = run(home, ['--owner-record', id, '--project', served.root], mk());
  assert.equal(r.code, 0, r.out);
  assert.equal(Goal.activePause(served.root, { warn: false }).paused, true);
  assert.equal(Goal.activePause(home.root, { warn: false }).paused, false);
  assert.match(r.out, new RegExp(`\\[${path.basename(served.root)}\\] stopped product-manager`));
  assert.doesNotMatch(r.out, new RegExp(`\\[${path.basename(home.root)}\\]`));
  assert.deepEqual(live, []);
});

test('stop: words that say everything cover the caller\'s own project and every product it serves, with no flag; --all-products adds every product on the host', () => {
  const home = project();
  const served = product(home);
  const other = product(home, { servedBy: null, withCos: true });
  const m = machine(home);
  const deps = { ...m.deps, roots: [served.root, other.root] };
  const r = run(home, ['--owner-record', ordered(home, 'stop everything')], deps);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual([home, served, other].map((x) => Goal.activePause(x.root, { warn: false }).paused), [true, true, false]);
  assert.equal(r.out.split('\n').filter((l) => /^\[.*\] stopped; \d+ stopped/.test(l)).length, 2, 'one summary line per product');
  // not everything said: own project only
  const home2 = project();
  const served2 = product(home2);
  run(home2, ['--owner-record', ordered(home2, 'pause the team')], { ...machine(home2).deps, roots: [served2.root] });
  assert.deepEqual([home2, served2].map((x) => Goal.activePause(x.root, { warn: false }).paused), [true, false]);
  // the explicit form reaches the unserved product too
  const r3 = run(home, ['--owner-record', ordered(home, 'stop everything'), '--all-products'], deps);
  assert.equal(Goal.activePause(other.root, { warn: false }).paused, true, r3.out);
});

test('stop: with several products another product\'s Chief of Staff is not "this session", and a role on another host is not claimed stopped', () => {
  const home = project();
  const other = product(home, { servedBy: null, withCos: true });
  // the other product also runs a role on host "mac"
  const f = path.join(other.root, '.delivery', 'team', 'team.json');
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  j.prefix = 'y';
  j.roles.push({ id: 'delivery-lead', brief: 'delivery/delivery-lead', host: 'mac', model: 'opus' });
  fs.writeFileSync(f, JSON.stringify(j));
  fs.writeFileSync(path.join(other.root, '.delivery', 'team', 'hosts.json'), JSON.stringify({ hosts: { pc: { kind: 'pc' }, mac: { kind: 'mac' } } }));
  const live = [session(home, 'chief-of-staff', 4000), { ...session(other, 'chief-of-staff', 4300), name: 'chief-of-staff@y' }];
  const m = machine(home);
  const deps = { ...m.deps, live: () => live.slice(), roots: [other.root], wakeRows: () => [], stop: (srv, pid) => { live.splice(live.findIndex((s) => s.pid === pid), 1); return true; } };
  const r = run(home, ['--owner-record', ordered(home, 'stop everything'), '--all-products'], deps);
  assert.deepEqual(live.map((s) => s.pid), [4000, 4300], 'every Chief of Staff stays up: the caller\'s, and the other product\'s');
  assert.match(r.out, new RegExp(`\\[${path.basename(home.root)}\\] kept chief-of-staff: it is this session`));
  assert.match(r.out, new RegExp(`\\[${path.basename(other.root)}\\] kept chief-of-staff: this product's Chief of Staff stays up so the owner can lift its pause`));
  assert.match(r.out, /delivery-lead: not stopped here: on host mac/);
  assert.equal(r.code, 1, 'something asked for is not confirmed stopped');
});

test('stop: a host manager caller leaves the Chief of Staff up for the owner\'s resume unless --include-self', () => {
  const t = project();
  const hmWho = { roleId: 'host-manager', instance: 'host-manager' };
  let m = machine(t);
  m.deps.ancestors = new Set();
  let r = run(t, ['--owner-record', ordered(t, 'stop everything')], m.deps, hmWho);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(m.live.map((s) => s.pid), [4000]);
  assert.match(r.out, /kept chief-of-staff: this product's Chief of Staff stays up/);
  const t2 = project();
  m = machine(t2);
  m.deps.ancestors = new Set();
  r = run(t2, ['--owner-record', ordered(t2, 'stop everything'), '--include-self'], m.deps, hmWho);
  assert.deepEqual(m.live, []);
});

test('stop: a wake that survives its stop is reported, and the exit is non-zero', () => {
  const t = project();
  const m = machine(t);
  m.deps.wakeAlive = () => true;
  const r = run(t, ['--owner-record', ordered(t, 'stop everything')], m.deps);
  assert.equal(r.code, 1);
  assert.match(r.out, /COULD NOT STOP wake of product-manager \(pid 6001\): still running after the stop/);
});

test('stop: every unit the plugin wrote for a role is stopped even with no live session, and run-session starts nothing while the stop holds', () => {
  const t = project();
  const unit = 'delivery-role-product-manager-x.service';
  const m = machine(t, { units: { byDir: { [dirOf(t, 'product-manager')]: { unit, written: true, own: [unit], hand: [] } } } });
  m.live = [session(t, 'chief-of-staff', 4000)];
  const r = run(t, ['--owner-record', ordered(t, 'stop everything')], m.deps);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(m.systemctl.filter((c) => c[2] === 'stop'), [['systemctl', '--user', 'stop', unit]]);
  assert.match(r.out, /stopped product-manager unit delivery-role-product-manager-x\.service/);
  // a unit that stays active is not claimed stopped
  const t2 = project();
  const m2 = machine(t2, { units: { byDir: { [dirOf(t2, 'product-manager')]: { unit, written: true, own: [unit], hand: [] } } } });
  m2.deps.exec = (c, a) => (a[1] === 'is-active' ? 'active\n' : '');
  const r2 = run(t2, ['--owner-record', ordered(t2, 'stop everything')], m2.deps);
  assert.equal(r2.code, 1);
  assert.match(r2.out, /still active after the stop/);
  // run-session: a plain stop leaves the Chief of Staff's unit reachable, a stop that included it holds it down, a role other than the host manager's is held
  assert.equal(HM.heldByStop(t.root, 'chief-of-staff'), null);
  assert.ok(HM.heldByStop(t.root, 'builder'));
  assert.equal(HM.heldByStop(t.root, 'host-manager'), null);
  const t3 = project();
  assert.equal(run(t3, ['--owner-record', ordered(t3, 'stop everything'), '--include-self'], machine(t3).deps).code, 0);
  assert.ok(HM.heldByStop(t3.root, 'chief-of-staff'));
  assert.equal(HM.heldByStop(t3.root, 'host-manager'), null);
  const s = HM.runSession(t3.root, { instance: 'chief-of-staff' }, { env: { DELIVERY_HOST: 'pc' }, hostname: 'pc', live: [] });
  assert.equal(s.code, 3, 'the non-restarting exit');
  assert.match(s.out, /the owner stopped the team/);
  const free = project();
  assert.doesNotMatch(String(HM.runSession(free.root, { instance: 'chief-of-staff' }, { env: { DELIVERY_HOST: 'pc' }, hostname: 'pc', live: [] }).out), /the owner stopped the team/);
});

test('stop: start.js --launch refuses, installs and starts nothing, while the pause holds', () => {
  const start = require('./start.js');
  const t = project();
  assert.equal(start.pausedBy(t.root), null);
  assert.equal(run(t, ['--owner-record', ordered(t, 'stop everything')], machine(t).deps).code, 0);
  assert.match(start.pausedBy(t.root), /paused the work/);
});

test('stop: a bare short quote is recorded as a stop only with the statement "stop", and goal.js stop requires that marker', () => {
  const t = project();
  const R = require('./lib/operator-records.js');
  const rec = (statement) => R.recordDecision({ projectRoot: t.root, cite: t.say('Stop'), quote: 'Stop', statement, scope: { beads: [], labels: [], initiatives: [] }, by: COS_BY });
  assert.throws(() => rec('owner decision'), /shorter than/);
  assert.throws(() => rec('stop everything now'), /shorter than/);
  assert.doesNotThrow(() => rec('stop'));
  // a record that rests on a short quote under another statement (made with a question beside it) is not a stop order
  const q = t.ask('pause', 'stopped').q;
  const withQuestion = R.recordDecision({ projectRoot: t.root, cite: t.say('halt'), quote: 'halt', statement: 'owner decision', scope: { beads: [], labels: [], initiatives: [] }, by: COS_BY, answers: [q] }).id;
  const r = run(t, ['--owner-record', withQuestion], machine(t).deps);
  assert.equal(r.code, 1);
  assert.match(r.out, /bare short word.*statement "stop"/);
  untouched(t);
});

test('stop: served_by is read from the committed manifest; --project with --all-products is a usage error; an unreadable host list is said and fails the exit', () => {
  const home = project();
  const served = product(home);
  const id = ordered(home, 'stop everything now');
  // the working file says served, the committed one does not
  const lying = { ...machine(home).deps, gitShow: () => JSON.stringify({ roles: [{ id: 'chief-of-staff', retired: true }] }) };
  const r = run(home, ['--owner-record', id, '--project', served.root], lying);
  assert.equal(r.code, 1);
  assert.match(r.out, /committed team\.json names no served_by/);
  untouched(served);
  // no committed manifest at all
  const none = run(home, ['--owner-record', id, '--project', served.root], { ...machine(home).deps, gitShow: () => { throw new Error('fatal: not a git repository'); } });
  assert.match(none.out, /committed .*team\.json cannot be read/);
  untouched(served);
  // both flags
  const both = run(home, ['--owner-record', id, '--project', served.root, '--all-products'], machine(home).deps);
  assert.equal(both.code, 2);
  assert.match(both.out, /--project and --all-products together/);
  untouched(served);
  untouched(home);
  // the words say everything and the host's team list is not JSON
  const cfg = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cfg-'));
  fs.mkdirSync(path.join(cfg, 'delivery'));
  fs.writeFileSync(path.join(cfg, 'delivery', 'host-teams.json'), '{ nope');
  const deps = { ...machine(home).deps, env: { DELIVERY_HOST: 'pc', XDG_CONFIG_HOME: cfg }, home: cfg };
  const u = run(home, ['--owner-record', id], deps);
  assert.equal(u.code, 1, u.out);
  assert.match(u.out, /COULD NOT CHECK the host's team list could not be read/);
  assert.equal(Goal.activePause(home.root, { warn: false }).paused, true, 'its own project is still stopped');
});

test('stop: under everything words no product\'s Chief of Staff session or unit is stopped without --include-self', () => {
  const home = project();
  const other = product(home, { servedBy: null, withCos: true });
  const unit = (t) => `delivery-role-chief-of-staff-${path.basename(t.root)}.service`;
  const byDir = { [dirOf(other, 'chief-of-staff')]: { unit: unit(other), written: true, own: [unit(other)], hand: [] } };
  const live = [{ ...session(other, 'chief-of-staff', 4300), name: 'chief-of-staff@x' }];
  const m = machine(home, { units: { byDir } });
  const r = run(home, ['--owner-record', ordered(home, 'stop everything'), '--all-products'], { ...m.deps, roots: [other.root], live: () => live.slice() });
  assert.deepEqual(m.systemctl.filter((c) => c[2] === 'stop'), []);
  assert.match(r.out, new RegExp(`\\[${path.basename(other.root)}\\] kept chief-of-staff`));
  const again = run(home, ['--owner-record', ordered(home, 'stop everything'), '--all-products', '--include-self'], { ...m.deps, roots: [other.root], live: () => live.slice(), ancestors: new Set() });
  assert.equal(m.systemctl.filter((c) => c[2] === 'stop').length >= 1, true, again.out);
});

test('run-session: the Chief of Staff unit is held by any include-self stop in force, and an unreadable pause fails open for it and for the host manager, closed for other role units', () => {
  const t = project();
  assert.equal(run(t, ['--owner-record', ordered(t, 'stop everything'), '--include-self'], machine(t).deps).code, 0);
  // a later plain stop does not release the hold
  const g = Goal.read(t.root);
  const plain = { ...g.fields.pause, include_self: undefined, at: new Date(Date.now() + 1000).toISOString() };
  delete plain.include_self;
  g.fields.pause = plain;
  g.history.push({ field: 'pause', ...plain });
  fs.writeFileSync(path.join(t.root, '.delivery', 'goal.json'), JSON.stringify(g));
  assert.ok(HM.heldByStop(t.root, 'chief-of-staff'));
  const boom = { activePause: () => { throw new Error('goal.json unreadable'); } };
  assert.equal(HM.heldByStop(t.root, 'chief-of-staff', { Goal: boom }), null);
  assert.equal(HM.heldByStop(t.root, 'host-manager', { Goal: boom }), null);
  assert.match(HM.heldByStop(t.root, 'builder', { Goal: boom }), /pause could not be read/);
});

test('goal.js show --project shows a product the caller serves, says which project in its first line, and refuses one it does not serve', () => {
  const home = project();
  const served = product(home);
  const stray = product(home, { servedBy: null, withCos: true });
  const deps = machine(home).deps;
  const show = (argv) => goal.main(['show', ...argv], { who: { root: home.root, ...COS }, stopDeps: deps });
  assert.equal(show([]).out.split('\n')[0], `showing project ${home.root}`);
  assert.equal(Goal.activePause(served.root, { warn: false }).paused, false);
  assert.equal(run(home, ['--owner-record', ordered(home, 'stop everything now'), '--project', served.root], machine(home).deps).code, 0);
  const r = show(['--project', served.root]);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out.split('\n')[0], `showing project ${served.root}`);
  assert.match(r.out, /work: paused|work: stopped|work: paused \(dec-/);
  assert.match(show([]).out, /work: not paused/);
  assert.equal(JSON.parse(goal.main(['show', '--json', '--project', served.root], { who: { root: home.root, ...COS }, stopDeps: deps }).out).project, served.root);
  const bad = show(['--project', stray.root]);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /is not a product .* serves/);
});

test('run-session: an off entry that does not verify does not release an include-self hold', () => {
  const t = project();
  assert.equal(run(t, ['--owner-record', ordered(t, 'stop everything'), '--include-self'], machine(t).deps).code, 0);
  const g = Goal.read(t.root);
  const off = { value: 'off', record: 'dec-chief-of-staff-999999', by: 'chief-of-staff', at: new Date(Date.now() + 1000).toISOString() };
  g.fields.pause = off;
  g.history.push({ field: 'pause', ...off });
  fs.writeFileSync(path.join(t.root, '.delivery', 'goal.json'), JSON.stringify(g));
  assert.equal(Goal.activePause(t.root, { warn: false }).paused, true);
  assert.ok(HM.heldByStop(t.root, 'chief-of-staff'));
});

// Found by stopping real sessions: a default the tests always replaced with a fake named a function its
// module does not export, so the command crashed on a real host. Every `X.name` the stop code reads from a
// module it requires must exist there.
test('owner-stop: every function it takes from another module by default exists in that module', () => {
  const src = fs.readFileSync(path.join(__dirname, 'lib', 'owner-stop.js'), 'utf8');
  const missing = [];
  const aliases = [...src.matchAll(/const (\w+) = require\('(\.[^']+)'\);/g)];
  assert.ok(aliases.length >= 4, 'the module aliases were found');
  for (const [, alias, rel] of aliases) {
    const mod = require(path.join(__dirname, 'lib', rel));
    for (const m of src.matchAll(new RegExp(`\\b${alias}\\.(\\w+)`, 'g'))) if (mod[m[1]] === undefined) missing.push(`${alias}.${m[1]} (${rel})`);
  }
  for (const m of src.matchAll(/require\('(\.[^']+)'\)\.(\w+)/g)) if (require(path.join(__dirname, 'lib', m[1]))[m[2]] === undefined) missing.push(`${m[1]}.${m[2]}`);
  assert.deepEqual([...new Set(missing)], []);
});

test('T2: the stop output ends with the one sentence the owner is told about resuming, true to how a resume happens; a stop that paused nothing says none', () => {
  const OS = require('./lib/owner-stop.js');
  const t = project();
  const r = run(t, ['--owner-record', ordered(t, 'stop everything')], machine(t).deps);
  const last = r.out.split('\n').pop();
  const why = 'The team is stopped because you wrote "stop everything". ';
  assert.equal(last, why + OS.RESUME_LINE);
  // true on this team (typed goal changes off): the click lifts it, and the pause is the record's to hold; it
  // says neither "only" nor "nothing before the click", which a record that stops verifying would make false
  assert.equal(last, `${why}To resume, tell me to resume: I will then show you one question box, and the pause lifts when you click Yes in it. Nothing starts again while the pause holds, and it holds until then.`);
  assert.doesNotMatch(last, /\bonly\b|before that/);
  // the second run (already paused) ends with it too; a refused run does not
  const again = run(t, ['--owner-record', Goal.read(t.root).fields.pause.record], machine(t).deps);
  assert.equal(again.out.split('\n').pop(), why + OS.RESUME_LINE);
  const partly = run(t, ['--owner-record', Goal.read(t.root).fields.pause.record], machine(t, { stopFails: true }).deps);
  assert.match(partly.out.split('\n').pop(), /^The team is stopped because you wrote "stop everything", but not everything is down yet\. To resume/);
  const refused = run(t, ['--owner-record', 'dec-nonexistent-1'], machine(t).deps);
  assert.notEqual(refused.code, 0);
  assert.doesNotMatch(refused.out, /To resume/);
  // M2: on a team whose team.json accepts the owner's typed words for goal changes, typed words to resume lift
  // the pause too (lib/goal.js recordProblem), and the sentence says so instead of "only when you click Yes"
  const typed = project();
  const tf = path.join(typed.root, '.delivery', 'team', 'team.json');
  fs.writeFileSync(tf, JSON.stringify({ ...JSON.parse(fs.readFileSync(tf, 'utf8')), goal: { free_text: true } }));
  const tr = run(typed, ['--owner-record', ordered(typed, 'stop everything')], machine(typed).deps);
  assert.equal(tr.out.split('\n').pop(), `${why}To resume, tell me to resume: I will then show you one question box, and the pause lifts when you click Yes in it; on this team your typed words to resume lift it too, once the typed judge confirms them. Nothing starts again while the pause holds, and it holds until then.`);
  // the sentence is made for the products paused: all of them typed, some of them, none
  const ft = (on) => ({ freeText: (r) => on.includes(r) });
  assert.equal(OS.resumeLine(['/w/garden'], ft([])), OS.RESUME_LINE);
  assert.match(OS.resumeLine(['/w/acme', '/w/garden'], ft([])), /I will then show you one question box for each product, and a product's pause lifts when you click Yes in its box\. Nothing starts again/);
  assert.match(OS.resumeLine(['/w/acme', '/w/garden'], ft(['/w/acme', '/w/garden'])), /click Yes in its box; for these products your typed words to resume lift it too, once the typed judge confirms them\. Nothing starts again while the pause holds/);
  assert.match(OS.resumeLine(['/w/acme', '/w/garden'], ft(['/w/garden'])), /click Yes in its box; for garden your typed words to resume lift it too, once the typed judge confirms them\. /);
  // and the typed path it names is real: with free_text on, a recorded typed instruction to resume is accepted for the pause field
  assert.equal(Goal.freeTextOn(typed.root), true);
  assert.equal(Goal.freeTextOn(t.root), false);
  // the role passes the line on, and words no resume of its own
  const brief = fs.readFileSync(path.join(__dirname, '..', 'roles', 'chief-of-staff.md'), 'utf8');
  assert.match(brief, /end your reply with the last line of its output exactly as printed/);
  assert.doesNotMatch(brief, /I will ask you one Yes\/No question/);
});

// ---- the owner's resume of a served product, taken by the Chief of Staff that serves it ----
const goalFile = (t) => { try { return fs.readFileSync(path.join(t.root, '.delivery', 'goal.json'), 'utf8'); } catch (err) { return null; } };
const at = (home, argv, deps, who = COS) => goal.main(argv, { who: { root: home.root, ...who }, stopDeps: deps, recordQuestion: ({ text }) => home.ask('pause', 'off', { text }).q });
// goal.js ask, the owner's click in the box it words, and the record of it -> the record's id
function yesTo(home, argv, deps, { answer = 'Yes', project: p } = {}) {
  const r = at(home, ['ask', 'pause', 'off', ...argv], deps);
  assert.equal(r.code, 0, r.out);
  const q = /Question (\S+):/.exec(r.out)[1];
  const text = JSON.parse(r.out.split('\n')[1]).questions[0].question;
  if (p) assert.equal(text, `Resume the work of ${path.basename(p)} (${p}) now?`);
  return home.decide(home.askUser(text, answer), answer, 'goal:pause=off', [q]);
}
const pausedAt = (t) => Goal.activePause(t.root, { warn: false }).paused;

test('resume: the owner\'s Yes taken by the serving Chief of Staff lifts the served product\'s pause and nothing else, once; the serving project\'s own pause stays as it is', () => {
  const home = project();
  const served = product(home);
  const deps = machine(home).deps;
  const P = ['--project', served.root];
  // nothing is asked for a product that is not paused
  const early = at(home, ['ask', 'pause', 'off', ...P], deps);
  assert.equal(early.code, 1);
  assert.match(early.out, /is not paused, so there is nothing to resume and nothing was asked/);

  assert.equal(run(home, ['--owner-record', ordered(home, 'pause the team'), ...P], deps).code, 0);
  assert.deepEqual([pausedAt(home), pausedAt(served), goalFile(home)], [false, true, null]);
  const id = yesTo(home, P, deps, { project: served.root });
  const r = at(home, ['set', 'pause', 'off', '--record', id, ...P], deps);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /pause = off under dec-\S+; this project's own goal sheet is unchanged\.\nStart its role sessions: `.*team-revive\.js start --project /);
  assert.deepEqual([pausedAt(home), pausedAt(served), goalFile(home)], [false, false, null]);
  assert.equal(Goal.mergePause(served.root), null);
  // the hold on a role unit reads the same resume: an --include-self stop it lifted holds nothing under a later stop
  assert.equal(run(home, ['--owner-record', ordered(home, 'stop everything now'), ...P, '--include-self'], machine(home).deps).code, 0);
  assert.ok(HM.heldByStop(served.root, 'chief-of-staff'));
  // one yes, one resume
  const twice = at(home, ['set', 'pause', 'off', '--record', id, ...P], deps);
  assert.equal(twice.code, 1);
  assert.match(twice.out, /already used/);
  assert.equal(pausedAt(served), true);
  assert.equal(at(home, ['set', 'pause', 'off', '--record', yesTo(home, P, deps), ...P], deps).code, 0);
  assert.equal(run(home, ['--owner-record', ordered(home, 'halt'), ...P], deps).code, 0);
  assert.equal(HM.heldByStop(served.root, 'chief-of-staff'), null);

  // both paused: each takes its own Yes, and one never lifts the other
  assert.equal(run(home, ['--owner-record', ordered(home, 'pause the team')], machine(home).deps).code, 0);
  const own = yesTo(home, [], deps);
  const theirs = yesTo(home, P, deps);
  assert.match(at(home, ['set', 'pause', 'off', '--record', own, ...P], deps).out, /answers a question that is not goal\.js's question/);
  assert.match(at(home, ['set', 'pause', 'off', '--record', theirs], deps).out, /answers a question that is not goal\.js's question/);
  assert.deepEqual([pausedAt(home), pausedAt(served)], [true, true]);
  const mine = goalFile(home);
  assert.equal(at(home, ['set', 'pause', 'off', '--record', theirs, ...P], deps).code, 0);
  assert.deepEqual([pausedAt(home), pausedAt(served), goalFile(home)], [true, false, mine]);
});

test('resume: a project not served, an uncommitted served_by, another role, a No, typed words and any other field are refused, and nothing is written', () => {
  const home = project();
  const served = product(home);
  const other = product(home, { servedBy: null, withCos: true });
  const deps = machine(home).deps;
  const P = ['--project', served.root];
  run(home, ['--owner-record', ordered(home, 'pause the team'), ...P], deps);
  const was = goalFile(served);
  const id = yesTo(home, P, deps);
  const set = (rec, argv = P, d = deps, who = COS) => at(home, ['set', 'pause', 'off', '--record', rec, ...argv], d, who);
  for (const cmd of [['ask', 'pause', 'off'], ['set', 'pause', 'off', '--record', id]]) assert.match(at(home, [...cmd, '--project', other.root], deps).out, /refused: .* is not a product .* serves/);
  // the working file says served, the committed one does not
  const lying = { ...deps, gitShow: () => JSON.stringify({ roles: [{ id: 'chief-of-staff', retired: true }] }) };
  assert.match(set(id, P, lying).out, /committed team\.json names no served_by/);
  assert.match(set(id, P, deps, { roleId: 'product-manager', instance: 'product-manager' }).out, /refused: the Chief of Staff asks/);
  assert.match(set(yesTo(home, P, deps, { answer: 'No' })).out, /is not Yes/);
  assert.match(at(home, ['set', 'pause', 'paused', '--record', id, ...P], deps).out, /changes this project's own goal sheet/);
  assert.match(at(home, ['ask', 'stall_hours', '3', ...P], deps).out, /changes this project's own goal sheet/);
  // typed words lift nothing in a served product, on a team that takes them for its own goal too, and the stop does not say they do
  for (const t of [home, served]) {
    const f = path.join(t.root, '.delivery', 'team', 'team.json');
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), goal: { free_text: true } }));
  }
  assert.match(set(home.decide(home.say('resume the team'), 'resume the team', 'goal:pause=off')).out, /is not the owner's Yes to goal\.js's question for/);
  assert.equal(goalFile(served), was);
  assert.equal(run(home, ['--owner-record', JSON.parse(was).fields.pause.record, ...P], deps).out.split('\n').pop(), `${path.basename(served.root)} is paused because you wrote "pause the team". ${require('./lib/owner-stop.js').RESUME_LINE}`);
  // an entry written for another product, by hand, resumes nothing
  const g = JSON.parse(was);
  const off = { value: 'off', record: id, owner_resume: true, store: home.root, product: other.root, at: new Date(Date.now() + 1000).toISOString() };
  fs.writeFileSync(path.join(served.root, '.delivery', 'goal.json'), JSON.stringify({ ...g, fields: { pause: off }, history: [...g.history, { field: 'pause', ...off }] }));
  assert.equal(pausedAt(served), true);
});

test('stop and resume: the ids of the serving project\'s records are not mistaken for the same ids the served project\'s own Chief of Staff gave before', () => {
  const home = project();
  const served = product(home);
  const deps = machine(home).deps;
  const P = ['--project', served.root];
  // both stores number their records from 1: a change the product's own Chief of Staff made has the ids used below
  const { ownerSets } = require('./testing/goal-fixture.js');
  assert.equal(ownerSets(served, 'stall_hours', 3).ok, true);
  assert.equal(ownerSets(served, 'idle_minutes', 40).ok, true);
  const used = Goal.read(served.root).history.map((h) => h.record);
  home.ask('pause', 'paused'); // the questions share the numbering
  const stop = ordered(home, 'pause the team');
  assert.ok(used.includes(stop), 'the ids collide');
  const r = run(home, ['--owner-record', stop, ...P], deps);
  assert.equal(r.code, 0, r.out);
  const id = yesTo(home, P, deps);
  assert.ok(used.includes(id));
  assert.equal(at(home, ['set', 'pause', 'off', '--record', id, ...P], deps).code, 0);
  assert.equal(pausedAt(served), false);
  assert.equal(Goal.value(served.root, 'stall_hours'), 3);
});

test('stop: doubt about whose words they are never lifts a stop in force; a click to make one and to lift one needs the proof', () => {
  const real = require('./lib/operator-records.js').verifyRecord;
  // the same records as a newer plugin reads what an older one stored later: whole, and not shown to be a person's
  const doubt = (...ids) => (root, id, o) => (root && ids.includes(id) ? { ok: false, id, chain: [], notes: [], code: 'not_by_person', error: 'x' } : real(root, id, o));
  const other = (id, code = 'not_human') => (root, rid, o) => (rid === id ? { ok: false, id, chain: [], notes: [], code, error: 'x' } : real(root, rid, o));
  const paused = (t, verifyRecord) => Boolean(Goal.activePause(t.root, { verifyRecord, warn: false }).paused);
  const typed = (t) => { const record = ordered(t, 'stop everything'); return { record, set: (verifyRecord) => Goal.stopOnOwnerWords({ root: t.root, who: COS, record, store: t.root, verifyRecord }) }; };
  const click = (t) => { const record = t.confirmAsk('pause', 'paused'); return { record, set: (verifyRecord) => Goal.set({ root: t.root, who: COS, field: 'pause', value: 'paused', record, verifyRecord }) }; };
  for (const make of [typed, click]) {
    const t = project();
    const s = make(t);
    assert.equal(s.set(doubt(s.record)).ok, false, 'not made on doubt');
    untouched(t);
    assert.equal(s.set().ok, true);
    assert.equal(paused(t, doubt(s.record)), true);
    assert.match(Goal.mergePause(t.root, { verifyRecord: doubt(s.record) }), /is in force/);
    for (const code of ['history_rewritten', 'chain_invalid', 'truncated', 'not_found', 'manifest_unavailable']) assert.equal(paused(t, other(s.record, code)), true, code);
    for (const code of ['not_human', 'test_input', 'quote_mismatch', 'superseded']) assert.equal(paused(t, other(s.record, code)), false, code);
    // a Yes to resume that is in doubt lifts nothing, whether the stop under it is in doubt or not; a proven one does
    const off = t.confirmAsk('pause', 'off');
    assert.equal(Goal.set({ root: t.root, who: COS, field: 'pause', value: 'off', record: off, verifyRecord: doubt(off) }).ok, false);
    assert.equal(Goal.set({ root: t.root, who: COS, field: 'pause', value: 'off', record: off }).ok, true);
    assert.equal(paused(t, doubt(off)), true);
    assert.equal(paused(t, doubt(off, s.record)), true);
    assert.equal(paused(t, doubt(s.record)), false);
    // a Yes whose record is damaged or out of reach keeps the team at work, unless the stop before it verifies now
    const lost = (code, ...ids) => (root, id, o) => (ids.includes(id) ? { ok: false, id, chain: [], notes: [], code, error: 'x' } : real(root, id, o));
    for (const code of ['chain_invalid', 'truncated', 'history_rewritten', 'manifest_unavailable', 'unknown_instance', 'cited_entry_missing', 'refresh_failed']) {
      assert.equal(paused(t, lost(code, off)), true, code);
      assert.equal(paused(t, lost(code, off, s.record)), false, code);
      assert.equal(Goal.resolve(t.root, 'pause', { verifyRecord: lost(code, off, s.record), warn: false }).from, off, code);
    }
    // one that a whole chain of records does not hold never was
    assert.equal(paused(t, lost('not_found', off, s.record)), true);
  }
  // the hold of the Chief of Staff's own unit reads the same entry
  const t = project();
  const s = typed(t);
  s.set();
  const e = Goal.read(t.root).fields.pause;
  assert.equal(Goal.stopEntryProblem(e, doubt(s.record)), null);
  assert.notEqual(Goal.stopEntryProblem(e, other(s.record)), null);
  // no other field is kept on doubt
  const b = t.confirmAsk('budget.weekly_units', '5');
  Goal.set({ root: t.root, who: COS, field: 'budget.weekly_units', value: '5', record: b });
  assert.equal(Goal.value(t.root, 'budget.weekly_units', { warn: false }), 5);
  assert.equal(Goal.value(t.root, 'budget.weekly_units', { warn: false, verifyRecord: doubt(b) }), null);
});

test('stop: one taken by a session on the old version, days after the upgrade, still holds', () => {
  const t = project();
  const record = ordered(t, 'stop everything');
  assert.equal(Goal.stopOnOwnerWords({ root: t.root, who: COS, record, store: t.root }).ok, true);
  // the store as those two versions leave it: the input without the mark, and a newer entry long before it
  const log = require('./lib/operator-log.js');
  const chain = require('./lib/chain.js');
  const dir = path.join(log.opDir(t.root), 'inputs', 'pc');
  const file = path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.ndjson')));
  const [first, ...rest] = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rest.length, 0);
  const mac = path.join(log.opDir(t.root), 'inputs', 'mac');
  fs.mkdirSync(mac, { recursive: true });
  const { prev, hash, by_person, ...old } = first;
  chain.appendEntry(path.join(mac, path.basename(file)), () => ({ ...old, id: 'in-mac-000001', host: 'mac', source: 'peer', by_person: false, captured_at: new Date(Date.parse(old.captured_at) - 3 * 864e5).toISOString() }));
  fs.rmSync(file);
  const h = chain.appendEntry(file, () => old).hash;
  log.dropHead(t.root, 'pc');
  const recs = path.join(log.opDir(t.root), 'records', 'chief-of-staff.ndjson');
  const rec = JSON.parse(fs.readFileSync(recs, 'utf8').trim());
  delete rec.prev; delete rec.hash; rec.cites_head[0].hash = h;
  fs.rmSync(recs);
  chain.appendEntry(recs, () => rec);
  log.dropHead(t.root, 'records/chief-of-staff');
  assert.equal(require('./lib/operator-records.js').verifyRecord(t.root, record).code, 'not_by_person');
  assert.equal(Goal.activePause(t.root, { warn: false }).paused, true);
  // the words ask for a stop, so they stop another product too
  assert.equal(Goal.stopOnOwnerWords({ root: project().root, who: COS, record, store: t.root }).ok, true);
});

test('stop: words typed in a background session stop the team; they lift nothing, and the owner\'s Yes does', () => {
  const t = project();
  const record = (words, statement, over = {}) => require('./lib/operator-records.js').recordDecision({ projectRoot: t.root, cite: t.say(words, { sessionKind: 'bg' }), quote: words, statement, scope: { beads: [], labels: [], initiatives: [] }, by: COS_BY, ...over }).id;
  const stop = record('stop everything', 'stop');
  const r = Goal.stopOnOwnerWords({ root: t.root, who: COS, record: stop, store: t.root });
  assert.equal(r.ok, true, r.error);
  assert.match(Goal.mergePause(t.root), /is in force/);
  assert.throws(() => record('resume the work now please', 'resume', { scope: { beads: [], labels: ['goal:pause=off'], initiatives: [] } }), (e) => e.code === 'not_by_person');
  assert.equal(Goal.set({ root: t.root, who: COS, field: 'pause', value: 'off', record: stop }).ok, false);
  assert.equal(Goal.activePause(t.root, { warn: false }).paused, true);
  const off = t.confirmAsk('pause', 'off');
  const yes = Goal.set({ root: t.root, who: COS, field: 'pause', value: 'off', record: off });
  assert.equal(yes.ok, true, yes.error);
  assert.equal(Goal.mergePause(t.root), null);
});

// ---- a product under a home folder: operator.js stores the question with the folder's owner taken out (lib/pii.js) ----
const { scrub } = require('./lib/pii.js');
// a served product in <a scratch folder>/home/<account>/garden, a path the filter changes
function inHome(home, base, account) {
  const t = product(home);
  const root = path.join(base, 'home', account, 'garden');
  fs.mkdirSync(path.dirname(root), { recursive: true });
  fs.renameSync(t.root, root);
  assert.notEqual(scrub(root), root, 'the filter changes this path');
  return { ...t, root };
}
const scratch = () => path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'goal-home-')), 'disk=');
// goal.js ask as it runs for real: the question is recorded as operator.js records it, the box shows it whole
function askIn(home, p, deps) {
  let stored = null;
  const r = goal.main(['ask', 'pause', 'off', '--project', p.root], { who: { root: home.root, ...COS }, stopDeps: deps, recordQuestion: ({ text }) => { stored = scrub(text); return home.ask('pause', 'off', { text: stored }).q; } });
  assert.equal(r.code, 0, r.out);
  const shown = JSON.parse(r.out.split('\n')[1]).questions[0].question;
  assert.equal(shown, `Resume the work of garden (${p.root}) now?`);
  assert.equal(stored, `Resume the work of garden (${scrub(p.root)}) now?`);
  return { q: /Question (\S+):/.exec(r.out)[1], shown };
}

test('resume: a served product under a home folder is stopped, asked about and resumed on the owner\'s Yes, whose record holds the question without the folder\'s owner', () => {
  const home = project();
  const served = inHome(home, scratch(), 'mara');
  const deps = machine(home).deps;
  const P = ['--project', served.root];
  assert.equal(run(home, ['--owner-record', ordered(home, 'pause the team'), ...P], deps).code, 0);
  assert.equal(pausedAt(served), true);
  const { q, shown } = askIn(home, served, deps);
  // a No to the same box resumes nothing
  const no = at(home, ['set', 'pause', 'off', '--record', home.decide(home.askUser(shown, 'No'), 'No', 'goal:pause=off', [q]), ...P], deps);
  assert.equal(no.code, 1);
  assert.match(no.out, /is not Yes/);
  const again = askIn(home, served, deps);
  const input = home.askUser(again.shown, 'Yes');
  const kept = require('./lib/operator-log.js').listInputs(home.root, { source: 'human' }).find((i) => i.id === input);
  assert.equal(kept.asked.question, scrub(shown), 'the capture is stored filtered too');
  const id = home.decide(input, 'Yes', 'goal:pause=off', [again.q]);
  const r = at(home, ['set', 'pause', 'off', '--record', id, ...P], deps);
  assert.equal(r.code, 0, r.out);
  // and each later read of the product finds the same Yes
  assert.equal(pausedAt(served), false);
  assert.equal(Goal.mergePause(served.root), null);
});

test('resume: a Yes counts only for the product its question box named, also where two products are stored under one name', () => {
  const home = project();
  const base = scratch();
  const [one, two] = [inHome(home, base, 'mara'), inHome(home, base, 'noor')];
  assert.equal(scrub(one.root), scrub(two.root));
  const deps = machine(home).deps;
  for (const p of [one, two]) assert.equal(run(home, ['--owner-record', ordered(home, 'pause the team'), '--project', p.root], deps).code, 0);
  const { q, shown } = askIn(home, one, deps);
  const id = home.decide(home.askUser(shown, 'Yes'), 'Yes', 'goal:pause=off', [q]);
  const r = at(home, ['set', 'pause', 'off', '--record', id, '--project', two.root], deps);
  assert.equal(r.code, 1);
  assert.ok(r.out.includes(`is not goal.js's question for pause = off for ${two.root}: ask that one (goal.js ask pause <value> --project ${two.root})`), r.out);
  assert.deepEqual([pausedAt(one), pausedAt(two)], [true, true]);
  assert.equal(at(home, ['set', 'pause', 'off', '--record', id, '--project', one.root], deps).code, 0);
  assert.deepEqual([pausedAt(one), pausedAt(two)], [false, true]);
});

test('resume: a capture from before the confirmation contract counts, in the sheet, only where its stored question names the product whole; it makes no resume', () => {
  const home = project();
  const old = (stored) => () => ({ ok: true, notes: [], chain: [
    { kind: 'decision', quote: 'Yes', scope: { labels: ['goal:pause=off'] }, answers_questions: [{ id: 'q-1', text: stored, minutes_before_answer: 1 }] },
    { kind: 'input', id: 'in-1', source: 'human', text: 'Yes', asked: { question: stored, options: ['Yes', 'No'], multiSelect: false, via: 'AskUserQuestion' } }] });
  const record = 'dec-chief-of-staff-000001';
  const resume = (p) => {
    const verifyRecord = old(scrub(Goal.questionText('pause', 'off', { product: p.root })));
    assert.match(Goal.resumeServed({ root: p.root, who: COS, record, store: home.root, verifyRecord }).error, /a capture with no contract makes no change/);
    const e = { value: 'off', record, window_hours: 24, owner_resume: true, store: home.root, product: p.root, by: 'chief-of-staff', at: new Date().toISOString() };
    fs.writeFileSync(sheet(p), JSON.stringify({ version: 2, fields: { pause: e }, history: [{ field: 'pause', ...e }] }));
    return Goal.resolve(p.root, 'pause', { verifyRecord, warn: false });
  };
  assert.equal(resume(product(home)).from, record);
  const r = resume(inHome(home, scratch(), 'mara'));
  assert.equal(r.from, 'default');
  assert.match(r.ignored, /did not answer goal\.js's question in a Yes\/No question box/);
});

// ---- what a read makes of a pause, a resume and the other fields when their evidence is gone ----
const LOG = require('./lib/operator-log.js');
const { ownerSets } = require('./testing/goal-fixture.js');
const records = (t) => path.join(LOG.opDir(t.root), 'records', 'chief-of-staff.ndjson');
const inputs = (t) => { const d = path.join(LOG.opDir(t.root), 'inputs', 'pc'); return path.join(d, fs.readdirSync(d).find((f) => f.endsWith('.ndjson'))); };
const rewrite = (file, from, to) => { const s = fs.readFileSync(file, 'utf8'); assert.ok(s.includes(from)); fs.writeFileSync(file, s.replace(from, to)); };
const sheet = (t) => path.join(t.root, '.delivery', 'goal.json');
// a file that is there and may not be opened (the sealed runner is root, whom no file mode stops); returns the way back
function refuse(file) {
  const was = { readFileSync: fs.readFileSync, openSync: fs.openSync };
  for (const k of Object.keys(was)) fs[k] = (p, ...a) => { if (p === file) throw Object.assign(new Error(`EACCES: permission denied, open '${file}'`), { code: 'EACCES' }); return was[k](p, ...a); };
  return () => Object.assign(fs, was);
}
const HISTORY = {
  'never paused': () => {},
  'paused in the box': (t) => ownerSets(t, 'pause', 'paused'),
  'stopped on typed words': (t) => Goal.stopOnOwnerWords({ root: t.root, who: COS, record: ordered(t, 'stop everything'), store: t.root }),
  'stopped, then resumed': (t) => { HISTORY['stopped on typed words'](t); return ownerSets(t, 'pause', 'off'); },
  'stopped, resumed, paused': (t) => { HISTORY['stopped, then resumed'](t); return ownerSets(t, 'pause', 'paused'); },
};
const teamFile = (t) => path.join(t.root, '.delivery', 'team', 'team.json');
const cursors = (t) => { const d = path.join(LOG.opDir(t.root), 'cursors'); return fs.readdirSync(d).map((f) => path.join(d, f)).filter((f) => JSON.parse(fs.readFileSync(f, 'utf8')).transcript); };
// what is gone -> [how, whether a skipped look back stays skipped, whether a resumed team works on where that differs]
const GONE = {
  nothing: [() => {}, true],
  'the transcript': [(t) => fs.unlinkSync(t.tr), true],
  'the right to read the transcript': [(t) => { fs.utimesSync(t.tr, 1, 1); return refuse(t.tr); }, true],
  'the store': [(t) => fs.rmSync(LOG.opDir(t.root), { recursive: true }), false, true],
  'the right to read the records': [(t) => refuse(records(t)), false, true],
  'a whole record line': [(t) => rewrite(records(t), '"kind"', '"kinD"'), false, true],
  'a whole input line': [(t) => rewrite(inputs(t), '"text"', '"texT"'), false, true],
  'team.json': [(t) => fs.unlinkSync(teamFile(t)), false, true],
  'a team.json without conflict markers': [(t) => fs.writeFileSync(teamFile(t), `<<<<<<< HEAD\n${fs.readFileSync(teamFile(t), 'utf8')}`), false, true],
  'a whole goal sheet': [(t) => fs.appendFileSync(sheet(t), '<<<'), false],
};
test('reads: a pause holds whatever evidence is gone, a resume holds without its evidence, and a team never paused is held by nothing missing', () => {
  for (const [gone, [take, skips, works = skips]] of Object.entries(GONE)) {
    for (const [was, make] of Object.entries(HISTORY)) {
      const t = project();
      const made = make(t);
      if (made) assert.equal(made.ok, true, made.error);
      if (was === 'never paused' && gone !== 'nothing') {
        // a fresh project, and one that has other settings and records
        if (gone === 'the store') assert.equal(pausedAt(t), false);
        ownerSets(t, 'idle_minutes', '40');
      }
      if (was === 'never paused') assert.equal(ownerSets(t, 'look_back', 'skip').ok, true);
      const back = take(t);
      const expected = was === 'never paused' ? gone === 'a whole goal sheet' : was === 'stopped, then resumed' ? !works : true;
      const say = `${was}; gone: ${gone}`;
      try {
        assert.equal(pausedAt(t), expected, say);
        assert.equal(Boolean(Goal.mergePause(t.root)), expected, `merges, ${say}`);
        if (was === 'never paused') assert.equal(Goal.value(t.root, 'look_back', { warn: false }), skips ? 'skip' : null, `look back, ${say}`);
      } finally { if (typeof back === 'function') back(); }
    }
  }
});

test('reads: with the transcript gone every field set before keeps its value and show says so; a change still needs the transcript', () => {
  const t = project();
  for (const [f, v] of [['budget.weekly_units', '300'], ['approvals', 'owner merges'], ['scope_add', 'garden, shed'], ['scope_remove', 'shed'], ['area_add', 'greenhouse'], ['look_back', 'skip'], ['pause', 'paused'], ['pause', 'off']]) assert.equal(ownerSets(t, f, v).ok, true, f);
  const values = () => ['budget.weekly_units', 'approvals', 'scope', 'areas', 'look_back', 'pause'].map((f) => Goal.value(t.root, f, { warn: false }));
  const set = [300, 'owner merges', ['garden'], ['greenhouse'], 'skip', 'off'];
  assert.deepEqual(values(), set);
  assert.ok(!Goal.showLines(t.root).some((l) => /transcript/.test(l)));
  const yes = t.confirmAsk('stall_hours', '5');
  fs.unlinkSync(t.tr);
  assert.deepEqual(values(), set);
  for (const f of ['budget.weekly_units', 'approvals', 'scope', 'areas', 'look_back', 'pause']) assert.match(Goal.showLines(t.root).find((l) => l.startsWith(`${f}:`)), / \(checked when it was set; its transcript has since been removed\)$/, f);
  assert.ok(!/transcript/.test(Goal.showLines(t.root).find((l) => l.startsWith('idle_minutes:'))));
  const r = Goal.set({ root: t.root, who: COS, field: 'stall_hours', value: '5', record: yes });
  assert.equal(r.ok, false);
  assert.match(r.error, /unresolved: its transcript/);
  // every other check still runs on the entry: a box that showed another question
  const u = project();
  const { q } = u.ask('stall_hours', '5');
  const record = u.decide(u.askUser('Is it five hours?', 'Yes'), 'Yes', 'goal:stall_hours=5', [q]);
  const e = { value: 5, record, ...Goal.bindingOf(u.root, record), window_hours: 24, by: 'chief-of-staff', at: new Date().toISOString() };
  fs.unlinkSync(u.tr);
  fs.writeFileSync(sheet(u), JSON.stringify({ version: 2, fields: { stall_hours: e }, history: [{ field: 'stall_hours', ...e }] }));
  assert.equal(Goal.value(u.root, 'stall_hours', { warn: false }), 2);
  // and another value in the sheet than the one the owner said Yes to
  const g = Goal.read(t.root);
  for (const e of [g.fields['budget.weekly_units'], g.history.find((h) => h.field === 'budget.weekly_units')]) e.value = 900;
  fs.writeFileSync(sheet(t), JSON.stringify(g));
  assert.equal(Goal.value(t.root, 'budget.weekly_units', { warn: false }), null);
});

test('reads: a served product under a home folder stays resumed when the transcript is gone, stays that product\'s resume alone, and works on once the serving project is gone; one that is stopped stays stopped', () => {
  const home = project();
  const base = scratch();
  const [one, two, three] = ['mara', 'noor', 'kim'].map((n) => inHome(home, base, n));
  const deps = machine(home).deps;
  for (const p of [one, two, three]) assert.equal(run(home, ['--owner-record', ordered(home, 'pause the team'), '--project', p.root], deps).code, 0);
  const { q, shown } = askIn(home, one, deps);
  const id = home.decide(home.askUser(shown, 'Yes'), 'Yes', 'goal:pause=off', [q]);
  assert.equal(at(home, ['set', 'pause', 'off', '--record', id, '--project', one.root], deps).code, 0);
  fs.unlinkSync(home.tr);
  assert.deepEqual([pausedAt(one), pausedAt(two)], [false, true]);
  fs.copyFileSync(sheet(one), sheet(two));
  assert.equal(pausedAt(two), true);
  assert.equal(at(home, ['set', 'pause', 'off', '--record', id, '--project', two.root], deps).code, 1);
  fs.renameSync(home.root, `${home.root}-moved`);
  assert.deepEqual([one, two, three].map(pausedAt), [false, true, true]);
  assert.match(Goal.showLines(one.root).find((l) => l.startsWith('pause:')), /^pause: off \(dec-\S+, \S+\) \(it holds; its record cannot be checked now: /);
});

test('reads: a resume that names a record that never was lifts nothing, also where the stop cannot be checked', () => {
  for (const record of ['dec-chief-of-staff-000099', 'dec-product-manager-000001', 'dec-1']) {
    const home = project();
    const served = product(home);
    assert.equal(ownerSets(served, 'stall_hours', 3).ok, true);
    assert.equal(Goal.stopOnOwnerWords({ root: served.root, who: COS, record: ordered(home, 'stop everything'), store: home.root }).ok, true);
    const g = Goal.read(served.root);
    const e = { value: 'off', record, by: 'chief-of-staff', at: new Date().toISOString() };
    fs.writeFileSync(sheet(served), JSON.stringify({ ...g, fields: { ...g.fields, pause: e }, history: [...g.history, { field: 'pause', ...e }] }));
    assert.equal(pausedAt(served), true);
    fs.renameSync(home.root, `${home.root}-moved`);
    assert.equal(pausedAt(served), true, record);
  }
});

test('reads: a stop that was lifted stays lifted when the store that held both is gone, and a later stop is read on its own', () => {
  const R = require('./lib/operator-records.js');
  const manager = project();
  const t = project();
  assert.equal(Goal.stopOnOwnerWords({ root: t.root, who: COS, record: ordered(t, 'stop everything'), store: t.root, includeSelf: true }).ok, true);
  assert.equal(ownerSets(t, 'pause', 'off').ok, true);
  const later = ordered(manager, 'stop everything');
  assert.equal(Goal.stopOnOwnerWords({ root: t.root, who: COS, record: later, store: manager.root }).ok, true);
  assert.equal(HM.heldByStop(t.root, 'chief-of-staff'), null);
  fs.rmSync(LOG.opDir(t.root), { recursive: true });
  assert.equal(pausedAt(t), true);
  assert.equal(HM.heldByStop(t.root, 'chief-of-staff'), null, 'the Chief of Staff was stopped by the lifted one only');
  // the later one turns out not to be the owner's: the team works, as it did before it
  const verifyRecord = (root, id, o) => (root === manager.root ? { ok: false, id, chain: [], notes: [], code: 'not_human', error: 'x' } : R.verifyRecord(root, id, o));
  assert.equal(Goal.activePause(t.root, { verifyRecord, warn: false }).paused, false);
  // one that was not lifted holds the Chief of Staff's unit too
  const u = project();
  assert.equal(Goal.stopOnOwnerWords({ root: u.root, who: COS, record: ordered(u, 'stop everything'), store: u.root, includeSelf: true }).ok, true);
  fs.rmSync(LOG.opDir(u.root), { recursive: true });
  assert.ok(HM.heldByStop(u.root, 'chief-of-staff'));
});

test('reads: a store that was lost and begun again holds other records under the old ids: a resumed team works on, and a pause holds', () => {
  const R = require('./lib/operator-records.js');
  const others = (t, n) => { for (let i = 0; i < n; i++) R.recordDecision({ projectRoot: t.root, cite: t.say(`please paint the shed number ${i}`), quote: 'please paint the shed', statement: 'paint', scope: { beads: [], labels: ['x'], initiatives: [] }, by: COS_BY }); };
  const rows = {
    'a stop and its resume are the first records': ['stopped, then resumed', 0, false],
    'a stop and its resume after another record': ['stopped, then resumed', 1, false],
    'paused in the box': ['paused in the box', 0, true],
    'stopped on typed words': ['stopped on typed words', 0, true],
  };
  for (const [row, [was, before, paused]] of Object.entries(rows)) {
    const t = project();
    others(t, before);
    HISTORY[was](t);
    assert.equal(pausedAt(t), paused, row);
    for (const until = Date.now() + 5; Date.now() < until;);
    fs.rmSync(LOG.opDir(t.root), { recursive: true });
    for (const n of [0, 1, 1, 4]) {
      others(t, n);
      assert.equal(pausedAt(t), paused, `${row}, ${n} more records`);
      assert.equal(Boolean(Goal.mergePause(t.root)), paused, row);
    }
  }
});

test('stop and resume: after the records were lost and begun again, a new order to stop is taken at the first try and so is the resume after it; a Yes already used is not', () => {
  const R = require('./lib/operator-records.js');
  for (const where of ['own', 'served']) {
    for (const before of [0, 1]) {
      const home = project();
      const t = where === 'own' ? home : product(home);
      const P = where === 'own' ? [] : ['--project', t.root];
      const deps = machine(home).deps;
      const say = `${where}, ${before} records before`;
      const stop = () => { const r = run(home, ['--owner-record', ordered(home, 'stop the work now please'), ...P], deps); assert.equal(r.code, 0, `${say}: ${r.out}`); assert.equal(pausedAt(t), true, say); };
      const set = (id) => at(home, ['set', 'pause', 'off', '--record', id, ...P], deps);
      const resume = () => { const r = set(yesTo(home, P, deps)); assert.equal(r.code, 0, `${say}: ${r.out}`); assert.equal(pausedAt(t), false, say); };
      for (let i = 0; i < before; i++) R.recordDecision({ projectRoot: home.root, cite: home.say('please paint the shed'), quote: 'please paint the shed', statement: 'paint', scope: { beads: [], labels: ['x'], initiatives: [] }, by: COS_BY });
      stop();
      resume();
      const { event } = Goal.read(t.root).fields.pause;
      for (const until = Date.now() + 5; Date.now() < until;);
      fs.rmSync(LOG.opDir(home.root), { recursive: true });
      stop();
      // the session's transcript is captured again, the used Yes with it
      const again = LOG.listInputs(home.root).find((i) => i.asked && i.asked.event_id === event);
      const { q } = home.ask('pause', 'off', { text: Goal.questionText('pause', 'off', { product: where === 'own' ? null : t.root }) });
      const r = set(home.decide(again.id, 'Yes', 'goal:pause=off', [q]));
      assert.equal(r.code, 1, say);
      assert.match(r.out, /was already used for pause/);
      assert.equal(pausedAt(t), true, say);
      resume();
    }
  }
});

test('reads: a record made in the same moment as its entry, or on a host whose clock is ahead, is still that entry\'s own', () => {
  const R = require('./lib/operator-records.js');
  const dated = (t, at) => { const g = Goal.read(t.root); for (const h of [...g.history, g.fields.pause]) h.at = at; fs.writeFileSync(sheet(t), JSON.stringify(g)); };
  const first = (t) => JSON.parse(fs.readFileSync(records(t), 'utf8').split('\n')[0]).ts;
  const revoked = (t) => R.revoke({ projectRoot: t.root, target: Goal.read(t.root).fields.pause.record, cite: t.say('not that one'), quote: 'not that one', statement: 'revoked', by: COS_BY });
  for (const at of [first, (t) => new Date(Date.parse(first(t)) - 300e3).toISOString()]) {
    const t = project();
    HISTORY['stopped on typed words'](t);
    dated(t, at(t));
    assert.equal(Goal.resolve(t.root, 'pause', { warn: false }).unchecked, undefined);
    // a pause and a resume whose own record was revoked are read as before
    const paused = project();
    HISTORY['paused in the box'](paused);
    dated(paused, at(paused));
    revoked(paused);
    assert.equal(pausedAt(paused), false);
    const resumed = project();
    HISTORY['stopped, then resumed'](resumed);
    dated(resumed, at(resumed));
    assert.equal(pausedAt(resumed), false);
    revoked(resumed);
    assert.equal(pausedAt(resumed), true);
  }
  // the older entries have no time of the words: the same moment is their own record too
  const old = project();
  HISTORY['stopped on typed words'](old);
  const g = Goal.read(old.root);
  for (const h of [...g.history, g.fields.pause]) { h.at = first(old); delete h.said; }
  fs.writeFileSync(sheet(old), JSON.stringify(g));
  assert.equal(Goal.resolve(old.root, 'pause', { warn: false }).unchecked, undefined);
});

test('reads: a transcript that is gone counts where this store captured it; a pause holds either way', () => {
  for (const [was, value, captured, not] of [['a budget', 'budget.weekly_units', 300, null], ['paused in the box', 'pause', 'paused', 'paused'], ['stopped, then resumed', 'pause', 'off', 'stopped']]) {
    const t = project();
    if (HISTORY[was]) HISTORY[was](t); else ownerSets(t, value, 300);
    const names = cursors(t);
    assert.ok(names.length);
    fs.unlinkSync(t.tr);
    assert.equal(Goal.value(t.root, value, { warn: false }), captured, was);
    for (const f of names) fs.writeFileSync(f, JSON.stringify({ transcript: path.join(path.dirname(t.tr), 'other.jsonl') }));
    assert.equal(Goal.value(t.root, value, { warn: false }), not, was);
  }
});

test('reads: a pause in the history holds where the field was taken out of the sheet, or something else was put in its place', () => {
  const t = project();
  HISTORY['stopped, resumed, paused'](t);
  const g = Goal.read(t.root);
  const stop = g.fields.pause.record;
  for (const pause of [undefined, g.history.find((h) => h.value === 'off'), { value: 'off' }]) {
    fs.writeFileSync(sheet(t), JSON.stringify({ version: 2, fields: { pause }, history: g.history }));
    const p = Goal.activePause(t.root, { warn: false });
    assert.deepEqual([p.paused, p.by], [true, stop]);
  }
});

test('reads: a pause whose own record speaks against it holds nobody', () => {
  const R = require('./lib/operator-records.js');
  const revoked = project();
  ownerSets(revoked, 'pause', 'paused');
  R.revoke({ projectRoot: revoked.root, target: Goal.read(revoked.root).fields.pause.record, cite: revoked.say('resume work'), quote: 'resume work', statement: 'revoked', by: COS_BY });
  fs.unlinkSync(revoked.tr);
  assert.equal(pausedAt(revoked), false);
  // a No, and a Yes to another value, written into the sheet as a pause
  for (const [asked, answer] of [['paused', 'No'], ['off', 'Yes']]) {
    const t = project();
    const record = t.confirmAsk('pause', asked, { answer });
    const e = { value: 'paused', record, ...Goal.bindingOf(t.root, record), window_hours: 24, by: 'chief-of-staff', at: new Date().toISOString() };
    fs.writeFileSync(sheet(t), JSON.stringify({ version: 2, fields: { pause: e }, history: [{ field: 'pause', ...e }] }));
    for (const take of [() => {}, () => fs.unlinkSync(t.tr)]) { take(); assert.equal(pausedAt(t), false, `${asked} ${answer}`); }
  }
});

test('reads: a stop on words said after the Yes wins over the resume, as it does when the resume is set', () => {
  const t = project();
  HISTORY['stopped on typed words'](t);
  const yes = t.confirmAsk('pause', 'off');
  HISTORY['stopped on typed words'](t);
  assert.match(Goal.set({ root: t.root, who: COS, field: 'pause', value: 'off', record: yes }).error, /the newer word holds/);
  const g = Goal.read(t.root);
  const e = { value: 'off', record: yes, ...Goal.bindingOf(t.root, yes), window_hours: 24, by: 'chief-of-staff', at: new Date().toISOString() };
  const written = (over) => { const x = { ...e, ...over }; fs.writeFileSync(sheet(t), JSON.stringify({ version: 2, fields: { pause: x }, history: [...g.history, { field: 'pause', ...x }] })); };
  for (const over of [{}, { said: new Date(Date.now() + 9e6).toISOString() }]) {
    written(over);
    assert.match(Goal.activePause(t.root, { warn: false }).held, /the owner stopped the team in dec-\S+ after the Yes in dec-\S+, and the newer word holds/);
    assert.equal(Goal.offHolds(t.root, Goal.read(t.root).fields.pause), false);
  }
  fs.writeFileSync(sheet(t), JSON.stringify({ version: 2, ...g }));
  assert.equal(ownerSets(t, 'pause', 'off').ok, true);
  assert.equal(pausedAt(t), false);
});

test('a damaged goal sheet holds the team, says what is damaged and how to repair it, is never written over, and an order to stop starts a new one', () => {
  for (const text of ['{ half', '', '[]', '{"fields":[]}', '{"history":{}}', '{"history":[null]}']) {
    const t = project();
    ownerSets(t, 'pause', 'paused');
    fs.writeFileSync(sheet(t), text);
    const p = Goal.activePause(t.root, { warn: false });
    assert.equal(p.paused, true, text);
    assert.match(Goal.mergePause(t.root), /^the owner's pause cannot be read \(\.delivery\/goal\.json is not /);
    assert.match(p.by, /^the goal sheet cannot be read: \.delivery\/goal\.json is not (JSON|a goal sheet); look\.js names the way to put it back; [^\n]*$/);
    assert.match(goal.main(['show'], { who: { root: t.root, ...COS }, bd: { show: () => null } }).out, /^the goal sheet cannot be read: /m);
    for (const [f, v] of [['pause', 'off'], ['idle_minutes', '40']]) assert.match(ownerSets(t, f, v).error, /cannot be read .* so nothing is written over it/);
    assert.equal(fs.readFileSync(sheet(t), 'utf8'), text);
    assert.equal(HM.heldByStop(t.root, 'chief-of-staff'), null, 'the way to the owner stays open');
    assert.equal(run(t, ['--owner-record', ordered(t, 'stop everything')], machine(t).deps).code, 0);
    assert.equal(Goal.read(t.root).damaged, undefined);
    assert.equal(pausedAt(t), true);
    const kept = fs.readdirSync(path.join(t.root, '.delivery')).filter((f) => f.startsWith('goal.json.damaged-'));
    assert.deepEqual(kept.map((f) => fs.readFileSync(path.join(t.root, '.delivery', f), 'utf8')), [text]);
    assert.equal(ownerSets(t, 'pause', 'off').ok, true);
    assert.equal(pausedAt(t), false);
  }
});

// an input in the form stored before the confirmation contract, added to the chain of a host
function oldCapture(t, text, { host = 'pc', captured = Date.now() } = {}) {
  const dir = path.join(LOG.opDir(t.root), 'inputs', host);
  fs.mkdirSync(dir, { recursive: true });
  const seq = LOG.listInputs(t.root).filter((e) => e.host === host).length + 1;
  const name = fs.readdirSync(dir).find((f) => f.endsWith('.ndjson')) || '2026-12.ndjson';
  return require('./lib/chain.js').appendEntry(path.join(dir, name), { id: `in-${host}-${String(seq).padStart(6, '0')}`, host, ts: new Date(Date.now() + 30 * 60e3).toISOString(), captured_at: new Date(captured).toISOString(),
    session_id: 's1', instance: 'chief-of-staff', role: 'chief-of-staff', source: 'human', text: 'Yes', text_sha256: require('crypto').createHash('sha256').update('Yes').digest('hex'), ext_id: `old-${seq}`, uuid: null, transcript_ref: null,
    asked: { via: 'AskUserQuestion', question: text, options: ['Yes', 'No'], multiSelect: false } }).id;
}
test('a capture from before the confirmation contract makes no change; an entry of the sheet that rests on one counts where the store was that old when it was stored', () => {
  const yes = (t, o) => { const { q, text } = t.ask('idle_minutes', '40'); return t.decide(oldCapture(t, text, o), 'Yes', 'goal:idle_minutes=40', [q]); };
  // refused when set; then the entry as an earlier version wrote it
  const written = (t, record) => {
    const r = Goal.set({ root: t.root, who: COS, field: 'idle_minutes', value: '40', record });
    assert.equal(r.ok, false);
    assert.match(r.error, /unresolved: a capture with no contract makes no change/);
    const g = Goal.read(t.root);
    const e = { value: 40, record, ...Goal.bindingOf(t.root, record), window_hours: 24, by: 'chief-of-staff', at: new Date().toISOString() };
    fs.writeFileSync(sheet(t), JSON.stringify({ version: 2, fields: { ...g.fields, idle_minutes: e }, history: [...g.history, { field: 'idle_minutes', ...e }] }));
    return Goal.resolve(t.root, 'idle_minutes', { warn: false });
  };
  const old = project();
  assert.equal(written(old, yes(old)).value, 40);
  // the store goes on under the contract: the older one counts as before
  assert.equal(ownerSets(old, 'briefing_lines', '9').ok, true);
  assert.equal(Goal.value(old.root, 'idle_minutes', { warn: false }), 40);
  // stored after the first one under the contract, or after an input with the later by_person mark: by the order of the chain, and by time across hosts
  for (const first of [(t) => ownerSets(t, 'briefing_lines', '9'), (t) => t.say('good morning')]) {
    for (const o of [{}, { captured: Date.now() - 9e8 }]) {
      const t = project();
      first(t);
      const r = written(t, yes(t, o));
      assert.equal(r.from, 'default');
      assert.match(r.ignored, /unresolved: a capture with no contract counts where it was stored before the store's first one under the contract/);
    }
  }
  const entries = (list) => list.map(([host, seq, at, more]) => ({ id: `in-${host}-00000${seq}`, host, captured_at: at, ...more }));
  const [a, b, c] = entries([['pc', 1, '2026-11-01T00:00:00Z', { asked: { via: 'AskUserQuestion' } }], ['mini', 1, '2026-11-02T00:00:00Z', { asked: { contract: 'delivery.confirmation/1' } }], ['pc', 2, '2026-11-03T00:00:00Z', { asked: { via: 'AskUserQuestion' } }]]);
  assert.deepEqual([a, c].map(LOG.beforeContract([a, b, c])), [true, false]);
});

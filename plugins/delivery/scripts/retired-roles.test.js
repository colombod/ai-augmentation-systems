// scripts/retired-roles.test.js — an existing team made small: some of its roles retired in team.json, and its own
// Chief of Staff retired and served by another project's (served_by), after every folder had been prepared. The
// project here is built like a real one (its Chief of Staff's records, prepared folders, roster entries, work held by
// a builder about to be retired, messages waiting for retired roles, a git remote), and the tools that read the team
// are run as the sessions that would run them, each a real process with a stand-in session above it.
require('./testing/role-env.js').clearRoleEnv();
require('./testing/own-tmp.js');
process.env.TZ = 'UTC';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { seatedTeam, GIT_ENV } = require('./testing/seated-team.js');
const { writeInstalls, writeMarketplace } = require('./testing/installs.js');
const { spawnInSession } = require('./testing/fake-procs.js');
const { registerInstance } = require('./lib/roster.js');
const IB = require('./lib/inbox.js');
const WD = require('./lib/watchdog.js');
const RW = require('./lib/role-watch.js');
const VERSION = require('./lib/plugin-version.js').runningVersion();

const COS = 'chief-of-staff';
const DM = 'delivery-lead';
const RECORD = 'dec-chief-of-staff-000001';
// a child outside every session is not told from one inside when a role session started this run by hand
const outsideSkip = (() => {
  const S = require('./lib/session-identity.js');
  return ['role', 'unclear'].includes(S.identify({ procs: S.realProcs() }).kind) ? 'a role session is above this test run: run it through scripts/testing/run-tests.js' : false;
})();

function host() {
  const acme = seatedTeam('acme', { commit: true });
  const garden = seatedTeam('garden', { base: acme.base, commit: true });
  const base = acme.base;
  const config = path.join(base, 'config');
  const home = path.join(base, 'home');
  const git = (dir, ...a) => cp.execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  cp.execFileSync('git', ['init', '-q', '--bare', path.join(base, 'garden.git')]);
  git(garden.root, 'remote', 'add', 'origin', path.join(base, 'garden.git'));
  git(garden.root, 'push', '-q', 'origin', 'HEAD:main');
  const now = new Date().toISOString();
  for (const [t, instances] of [[acme, [COS, DM]], [garden, [COS, 'staffing', 'product-manager', DM, 'spike-researcher', 'builder-1', 'builder-2']]]) {
    for (const i of instances) {
      const d = t.dir(i);
      t.setMarker(i, { ...t.marker(i), host: 'pc', prepared_with: VERSION });
      registerInstance(t.root, { instance: i, session_id: `s-${t.name}-${i}`, host: 'pc', model: 'sonnet', role_dir: d, now });
      writeInstalls(config, [d], VERSION);
    }
    fs.mkdirSync(path.join(t.root, '.beads'), { recursive: true });
  }
  writeMarketplace(config, VERSION);
  const HM = require('./lib/host-manager.js');
  const teams = HM.hostFile({}, home);
  fs.mkdirSync(path.dirname(teams), { recursive: true });
  fs.writeFileSync(teams, JSON.stringify({ teams: [acme.root, garden.root] }));
  const bead = (id, title, more) => ({ id, title, status: 'open', type: 'task', parent: null, labels: [], metadata: {}, notes: '', priority: 2, description: '', assignee: 'dev@pc/builder-2', created_at: now, updated_at: now, ...more });
  fs.writeFileSync(path.join(garden.root, '.beads', 'fake-store.json'), JSON.stringify({ issues: { 'ex-1': bead('ex-1', 'Plant list', { status: 'in_progress' }), 'ex-2': bead('ex-2', 'Seed list') }, deps: [] }));
  fs.writeFileSync(path.join(acme.root, '.beads', 'fake-store.json'), JSON.stringify({ issues: {}, deps: [] }));
  const log = path.join(base, 'claude.ndjson');
  // the serving Chief of Staff's session is open; its pid is a live process (this one)
  const agents = [{ cwd: acme.dir(COS), name: 'chief-of-staff-7f', status: 'idle', pid: process.pid, sessionId: `s-acme-${COS}` }];
  const env = { ...process.env, ...GIT_ENV, HOME: home, XDG_CONFIG_HOME: '', XDG_STATE_HOME: '', CLAUDE_CODE_SESSION_ID: '', CLAUDE_CONFIG_DIR: config, DELIVERY_HOST: 'pc', BD_FAKE_STORE: 'beads-dir',
    PATH: `${path.join(__dirname, 'testing')}${path.delimiter}${process.env.PATH}`, DELIVERY_CLAUDE_BIN: path.join(__dirname, 'testing', 'fake-claude.js'), FAKE_CLAUDE_AGENTS: JSON.stringify(agents), FAKE_CLAUDE_LOG: log };
  // run a script as a command of an instance's session, or from outside every session (inst null)
  const run = (t, inst, script, ...args) => {
    const file = path.join(__dirname, script);
    const r = inst ? spawnInSession(t.dir(inst), 'node', [file, ...args], { env: { ...env, DELIVERY_ROLE: inst, DELIVERY_ROLE_DIR: t.dir(inst), DELIVERY_PROJECT_ROOT: t.root } })
      : cp.spawnSync('node', [file, ...args], { cwd: t.root, env, encoding: 'utf8' });
    return { code: r.status, out: `${r.stdout}${r.stderr}`.trim() };
  };
  // the owner's word, recorded by garden's own Chief of Staff while it still runs
  const tr = path.join(base, 'transcript.jsonl');
  fs.writeFileSync(tr, `${JSON.stringify({ type: 'user', origin: { kind: 'human' }, promptId: 'p1', uuid: 'u1', timestamp: '2099-10-13T10:00:01.000Z', sessionId: 'sess-g', message: { role: 'user', content: 'Use Postgres for the plant list.' } })}\n`);
  fs.writeFileSync(path.join(garden.dir(COS), '.delivery-session'), 'sess-g');
  fs.writeFileSync(path.join(garden.dir(COS), '.delivery-transcript'), tr);
  for (const a of [['operator.js', 'sync'], ['operator.js', 'record', '--cite', 'in-pc-000001', '--quote', 'Use Postgres for the plant list.', '--statement', 'Postgres for the plant list'],
    ['owner-queue.js', 'add', '--kind', 'signin', '--what', 'Sign in to the shop', '--where', 'the browser', '--steps', 'open it and sign in']]) {
    const r = run(garden, COS, ...a);
    assert.equal(r.code, 0, `${a.join(' ')}: ${r.out}`);
  }
  IB.queue(garden.root, { to: 'builder-2', from: DM, summary: 'rebase', message: 'please rebase the plant list' });
  IB.queue(garden.root, { to: COS, from: DM, summary: 'budget', message: 'ask the owner for the budget' });
  return { acme, garden, base, config, run, git, log };
}
const teamOf = (t) => JSON.parse(fs.readFileSync(path.join(t.root, '.delivery', 'team', 'team.json'), 'utf8'));
// the change itself: the roster tool for each role, then the Chief of Staff's entry, committed
function makeSmall(h) {
  for (const i of ['staffing', 'spike-researcher', 'builder-2']) {
    const r = h.run(h.garden, null, 'team-role.js', 'change', i, '--retired', 'true');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /once no session of it is open, upgrade-teams\.js removes the plugin from that folder/);
    assert.doesNotMatch(r.out, /[Pp]repare/);
  }
  const team = teamOf(h.garden);
  Object.assign(team.roles.find((r) => r.id === COS), { retired: true, served_by: h.acme.root });
  fs.writeFileSync(path.join(h.garden.root, '.delivery', 'team', 'team.json'), JSON.stringify(team, null, 2));
  h.git(h.garden.root, 'commit', '-q', '-am', 'served');
}

test('a team made small: every tool that reads it tells the truth, from the serving Chief of Staff and from the team\'s own Delivery Manager', { skip: outsideSkip }, () => {
  const h = host();
  makeSmall(h);
  const { acme, garden, run } = h;
  const at = ['--project', garden.root];
  const cos = (...a) => run(acme, COS, ...a);
  const dm = (...a) => run(garden, DM, ...a);

  // versions and the upgrade
  assert.equal(cos('versions.js').code, 0);
  const dry = cos('upgrade-teams.js', '--dry-run');
  assert.equal(dry.code, 0, dry.out);
  for (const i of [COS, 'staffing', 'spike-researcher', 'builder-2']) assert.match(dry.out, new RegExp(`garden/${i}: retired in team\\.json: would remove its plugin install`));
  assert.match(dry.out, /garden\/builder-1: already on/);

  // the team's status: who serves it, and what is left with a retired role
  for (const r of [cos('team-status.js', ...at), dm('team-status.js')]) {
    assert.match(r.out, /\| chief-of-staff \|.*\| served by acme \|/);
    assert.match(r.out, /\| builder-2 \|.*\| retired \|/);
    assert.match(r.out, /Would hand on: 1 message for chief-of-staff, which is retired, to the Chief of Staff that serves this project/);
  }

  // the watchdog's reads: of the product asked for, never of the caller's own in its place
  for (const r of [cos('watchdog.js', 'check', ...at), dm('watchdog.js', 'check')]) {
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Held by a retired role: ex-1 \(in_progress\) is with builder-2/);
    assert.match(r.out, /Held by a retired role: ex-2 \(open\) is with builder-2/);
    assert.match(r.out, /Waiting: 1 message for builder-2, which is retired: delivery-lead answers for it/);
    assert.doesNotMatch(r.out, /No stall/);
  }
  const pass = cos('watchdog.js', 'pass', ...at);
  assert.match(pass.out, /1 message waiting for builder-2, which is retired: you answer for it/);
  assert.match(pass.out, /fails: retired in team\.json, so it runs no session[\s\S]*action: release: builder-2 is retired/);
  assert.match(cos('watchdog.js', 'pass', '--record', ...at).out, /pass --record is the Delivery Manager's/);
  const back = dm('watchdog.js', 'check', '--project', acme.root);
  assert.equal(back.code, 1);
  assert.match(back.out, /is not a product .* serves/);
  // from outside a session --project is any project, as before
  assert.match(run(garden, null, 'watchdog.js', 'check', '--project', acme.root).out, /No stall/);

  // the serving Chief of Staff installs the watchdog and starts the roles; a retired one is never started
  const inst = cos('watchdog.js', 'install', ...at);
  assert.equal(inst.code, 0, inst.out);
  assert.match(inst.out, new RegExp(`run --project ${garden.root}`));
  const start = cos('team-revive.js', 'start', '--dry-run', ...at);
  assert.equal(start.code, 0, start.out);
  assert.match(start.out, /builder-1/);
  assert.doesNotMatch(start.out, /(staffing|spike-researcher|builder-2)@ex/);

  // who to write to
  const to = dm('session-address.js', COS);
  assert.equal(to.code, 0, to.out);
  assert.match(to.out, /chief-of-staff is retired here; the Chief of Staff of .*acme serves this project\.\nchief-of-staff: send to "chief-of-staff-7f"/);
  assert.match(dm('session-address.js', 'builder-2').out, /builder-2 is retired; delivery-lead answers for it\.\nNo session of delivery-lead runs now/);
  assert.match(cos('session-address.js', 'staffing', ...at).out, /staffing is retired; delivery-lead answers for it/);

  // what is being built, what waits on the owner
  assert.match(cos('building.js', ...at).out, /1 piece of work is marked in progress but no builder session is running\.\ngarden: Plant list \(ex-1\): held by builder-2, it is retired, so nobody works on this until it is reassigned/);
  assert.match(cos('products.js', ...at).out, /\[garden\] owner step: .*Sign in to the shop/);
  assert.match(cos('goal.js', 'show', ...at).out, new RegExp(`showing project ${garden.root}`));
  const ask = cos('goal.js', 'ask', 'stall_hours', '3', ...at);
  assert.equal(ask.code, 1, 'a change asked for another project is not made to the caller\'s own');
  assert.match(ask.out, /refused: ask changes this project's own goal sheet/);
  const queue = cos('owner-queue.js', 'list', ...at);
  assert.match(queue.out, /Sign in to the shop/);
  assert.doesNotMatch(cos('owner-queue.js', 'list').out, /Sign in to the shop/);
  // the step the retired Chief of Staff left is closed by the one that serves the project
  const step = JSON.parse(cos('owner-queue.js', 'list', '--json', ...at).out)[0].id;
  assert.equal(cos('owner-queue.js', 'done', step, ...at).code, 0);
  assert.deepEqual(JSON.parse(cos('owner-queue.js', 'list', '--json', ...at).out), []);
  assert.match(dm('owner-queue.js', 'list', '--project', acme.root).out, /is not a product .* serves/);

  // what the retired Chief of Staff recorded still verifies
  for (const r of [dm('operator.js', 'verify', RECORD), cos('operator.js', 'verify', RECORD, ...at)]) assert.equal(r.code, 0, r.out);

  // its unit, still enabled on the host, starts nothing and is not restarted for it
  const unit = cos('host-manager.js', 'run-session', ...at, '--instance', COS);
  assert.equal(unit.code, 3, unit.out);
  assert.match(unit.out, /chief-of-staff is retired in team\.json .*systemctl --user disable --now delivery-role-chief-of-staff-/);
});

test('a team made small: the watchdog\'s wake hands the retired builder\'s work and message to the Delivery Manager, and the retired Chief of Staff\'s message to the project that serves it, once', { skip: outsideSkip }, () => {
  const h = host();
  makeSmall(h);
  const { acme, garden } = h;
  const wake = (...a) => h.run(garden, null, 'watchdog.js', 'wake', ...a, '--project', garden.root);
  assert.match(wake('--dry-run').out, /Would hand on: 1 message for chief-of-staff/);
  assert.deepEqual(IB.pending(acme.root), [], 'a dry run moves nothing');

  const r = wake();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Handed on: 1 message for chief-of-staff, which is retired/);
  assert.match(r.out, /Woke delivery-lead/);
  const there = IB.pending(acme.root);
  assert.deepEqual(there.map((m) => [m.to, m.entries.length, m.entries[0].from, m.entries[0].summary]), [[COS, 1, 'delivery-lead (garden)', 'budget']]);
  assert.match(there[0].entries[0].message, /to chief-of-staff of garden \(.*\), a project you serve: ask the owner for the budget/);
  // the serving project's own watchdog wakes its Chief of Staff with it
  const st = WD.stalls({ team: teamOf(acme), messages: there, sessions: [] }).stalls;
  assert.deepEqual(st.map((s) => [s.kind, s.target]), [['message', COS]]);

  assert.deepEqual(IB.pending(garden.root), [], 'both messages are handed over');
  const prompt = WD.logRows(garden.root).filter((x) => x.type === 'wake').map((x) => x.prompt).join('\n');
  assert.match(prompt, /These were sent to builder-2, which is retired; you answer for it\..*please rebase the plant list/);
  assert.match(prompt, /ex-1 is in_progress with builder-2, which is retired/);
  wake();
  assert.equal(IB.pending(acme.root)[0].entries.length, 1, 'a second pass hands nothing on twice');
});

// ---- the pieces ----
const T = (roles, more = {}) => ({ project: 'garden', prefix: 'ex', roles, ...more });
const live = [{ id: DM, host: 'pc' }, { id: 'builder', host: 'pc', instances: [{ id: 'builder-1' }, { id: 'builder-2', retired: true }] }];

test('inbox standIn: a retired role\'s stand-in is the Delivery Manager, then the Chief of Staff, or the project that serves this one; a live or unknown name has none', () => {
  const cos = { id: COS, host: 'pc' };
  const served = { ...cos, retired: true, served_by: '/srv/acme' };
  assert.equal(IB.standIn(T([cos, ...live]), 'builder-1'), null);
  assert.equal(IB.standIn(T([cos, ...live]), 'nobody'), null);
  assert.equal(IB.standIn({}, 'builder-2'), null);
  assert.deepEqual(IB.standIn(T([cos, ...live]), 'builder-2'), { instance: 'builder-2', to: DM });
  assert.deepEqual(IB.standIn(T([cos, ...live]), 'builder-2@ex'), { instance: 'builder-2', to: DM });
  assert.equal(IB.standIn(T([cos, ...live]), 'builder-2@other'), null);
  assert.deepEqual(IB.standIn(T([cos, { ...live[0], retired: true }]), DM), { instance: DM, to: COS });
  assert.deepEqual(IB.standIn(T([served, ...live]), COS), { instance: COS, served: '/srv/acme' });
  assert.deepEqual(IB.standIn(T([served, { ...live[0], retired: true }, live[1]]), 'builder-2'), { instance: 'builder-2', served: '/srv/acme' });
  assert.deepEqual(IB.standIn(T([{ ...cos, retired: true }, ...live]), COS), { instance: COS, to: DM });
  assert.deepEqual(IB.standIn(T([{ ...cos, retired: true }]), COS), { instance: COS, none: true });
});

test('inbox forwardServed: messages stay, and it is said nobody reads them, while served_by is not committed or the serving project has no live Chief of Staff', () => {
  const acme = seatedTeam('acme');
  const garden = seatedTeam('garden', { base: acme.base, servedBy: acme.root });
  IB.queue(garden.root, { to: COS, from: DM, message: 'one' });
  IB.queue(garden.root, { to: COS, from: DM, message: 'two' });
  const team = teamOf(garden);
  const own = () => IB.forwardServed(garden.root, team, { deps: { gitShow: () => JSON.stringify({ ...team, roles: team.roles.map((r) => ({ ...r, served_by: undefined })) }) } });
  assert.match(own()[0], /^Nobody reads: 2 messages for chief-of-staff, which is retired; .*names no served_by.*They are kept in /);
  const deps = { gitShow: () => JSON.stringify(team) };
  const at = path.join(acme.root, '.delivery', 'team', 'team.json');
  const there = teamOf(acme);
  fs.writeFileSync(at, JSON.stringify({ ...there, roles: there.roles.map((r) => (r.id === COS ? { ...r, retired: true } : r)) }));
  assert.match(IB.forwardServed(garden.root, team, { deps })[0], /has no live Chief of Staff/);
  assert.equal(IB.pending(garden.root)[0].entries.length, 2);
  fs.writeFileSync(at, JSON.stringify(there));
  assert.match(IB.forwardServed(garden.root, team, { deps })[0], /^Handed on: 2 messages/);
  assert.deepEqual(IB.pending(garden.root), []);
  assert.deepEqual(IB.pending(acme.root)[0].entries.map((e) => /: (one|two)$/.exec(e.message)[1]), ['one', 'two']);
});

test('watchdog stalls: work a retired instance holds is told to the Delivery Manager at once and once; work told by another rule, closed work and a live holder\'s are not told by this one', () => {
  const now = '2026-10-13T12:00:00Z';
  const old = '2026-10-10T12:00:00Z';
  const bead = (id, more = {}) => ({ id, status: 'in_progress', type: 'task', assignee: 'dev@pc/builder-2', labels: [], metadata: {}, notes: '', created_at: old, updated_at: old, ...more });
  const beads = [bead('b-now', { updated_at: now }), bead('b-old'), bead('b-open', { status: 'open' }), bead('b-closed', { status: 'closed' }), bead('b-later', { status: 'deferred' }), bead('b-epic', { type: 'epic' }),
    bead('b-review'), bead('b-live', { assignee: 'dev@pc/builder-1' }), bead('b-blocked', { notes: 'Blocked: waits for the shop' })];
  const reviews = [{ pr: '7', state: 'waiting', beads: ['b-review'], owners: ['builder-2'] }, { pr: '8', state: 'sent-back', beads: ['b-old'], owners: ['builder-2'], sentBack: { id: 'r-1', at: old, reason: 'ci' } }];
  const s = WD.stalls({ beads, now, team: T(live), reviews, sessions: [] }).stalls;
  const mine = s.filter((x) => /^retired:/.test(x.key));
  assert.deepEqual(mine.map((x) => [x.bead, x.target]), [['b-now', DM], ['b-old', DM], ['b-open', DM]]);
  assert.ok(!s.some((x) => /^quiet:b-old/.test(x.key)), 'the two-hour rule does not tell it again');
  assert.ok(s.some((x) => /^quiet:b-live/.test(x.key)));
  // a pull request sent back to a retired builder goes to the Delivery Manager
  const back = s.filter((x) => x.kind === 'review');
  assert.deepEqual(back.map((x) => x.target), [DM]);
  assert.match(back[0].prompt, /PR 8 was sent back to builder-2 .*retired.*Reassign b-old/);
  // a retired Delivery Manager is not the one told
  const two = WD.stalls({ beads: [bead('b-old')], now, sessions: [], team: T([{ id: DM, host: 'pc', instances: [{ id: 'delivery-lead-1', retired: true }, { id: 'delivery-lead-2' }] }, live[1]]) }).stalls;
  assert.deepEqual([...new Set(two.map((x) => x.target))], ['delivery-lead-2']);
});

test('the Delivery Manager\'s pass: a retired holder\'s work is reassigned to a free builder or released, never restarted; a retired Staffing is asked nothing', () => {
  const now = '2026-10-13T12:00:00Z';
  const beads = [{ id: 'b-1', status: 'in_progress', assignee: 'dev@pc/builder-2', updated_at: '2026-10-13T06:00:00Z' }];
  const base = { now, beads, builders: ['builder-1'], retired: { 'builder-2': DM } };
  assert.deepEqual(RW.pass(base).instances.map((x) => [x.action.kind, x.action.beads]), [['release', ['b-1']]]);
  const free = RW.pass({ ...base, sessions: [{ instance: 'builder-1', lastActive: Date.parse(now) }] });
  assert.deepEqual([free.instances[0].action.kind, free.instances[0].action.to], ['reassign', 'builder-1']);
  const t = seatedTeam('garden');
  const team = teamOf(t);
  const bd = { list: () => [], ready: () => [] };
  assert.equal(RW.read(t.root, { bd, now, team, live: [] }).staffing, 'staffing');
  team.roles.find((r) => r.id === 'staffing').retired = true;
  assert.equal(RW.read(t.root, { bd, now, team, live: [] }).staffing, COS);
});

test('team-role: a Chief of Staff brought back is no longer served by another project', () => {
  const t = seatedTeam('garden', { servedBy: '/srv/acme', commit: true });
  const r = cp.spawnSync('node', [path.join(__dirname, 'team-role.js'), 'change', COS, '--retired', 'false', '--project', t.root], { cwd: t.root, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  assert.equal(r.status, 0, r.stderr);
  const cos = teamOf(t).roles.find((x) => x.id === COS);
  assert.ok(!('retired' in cos) && !('served_by' in cos));
  assert.match(r.stdout, /no longer served by \/srv\/acme/);
});

test('team-revive: a role running twice is told to the Chief of Staff when Staffing is retired, and a message nobody answers for is no work in flight', () => {
  const TR = require('./team-revive.js');
  const t = seatedTeam('garden');
  const team = teamOf(t);
  let n = 0;
  const told = () => { const to = []; n += 1; TR.tellTwice(t.root, team, { instances: [{ instance: 'builder-1', twice: 'two', twiceIds: [`a${n}`, `b${n}`] }] }, { now: '2026-10-13T12:00:00Z', queue: (r, m) => to.push(m.to) }); return to; };
  assert.deepEqual(told(), ['staffing']);
  team.roles.find((r) => r.id === 'staffing').retired = true;
  assert.deepEqual(told(), [COS]);
  IB.queue(t.root, { to: 'staffing', from: DM, message: 'x' });
  const waiting = (x) => TR.gather(t.root, x, { env: {}, live: [], prs: [], bd: { list: () => [] } }).messages.length;
  assert.equal(waiting(team), 1, 'the Delivery Manager answers for it');
  assert.equal(waiting({ ...team, roles: team.roles.map((r) => ([DM, COS].includes(r.id) ? { ...r, retired: true } : r)) }), 0);
});

// The watchdog reads who works from this host, not from what sessions registered weeks ago (459t.29).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WD = require('./lib/watchdog.js');
const RO = require('./lib/roster.js');
const RW = require('./lib/role-watch.js');
const HO = require('./lib/handoff.js');
const OS = require('./lib/one-session.js');
const { harness } = require('./testing/role-harness.js');
const { transcriptAt } = require('./testing/transcript-at.js');
const watchdog = require('./watchdog.js');

const DM = 'delivery-lead';
const MIN = 60e3;
const H = 3600e3;
const NOW = Date.parse('2026-11-20T12:00:00Z');
const iso = (t) => new Date(t).toISOString();
process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-cfg-'));

const say = (at, content = [{ type: 'text', text: 'ok' }]) => ({ type: 'assistant', timestamp: iso(at), message: { role: 'assistant', content } });
const use = (at, id, name, input) => say(at, [{ type: 'tool_use', id, name, input }]);
// a transcript of the role as Claude Code keeps it: in the folder named after the session's own
const wrote = (h, instance, id, at, rows = [say(at)], sub = '') => transcriptAt(process.env.CLAUDE_CONFIG_DIR, h.roleDir(instance), id, at, { rows, sub });
const open = (h, instance, id, status = 'idle', started = NOW - 9 * H) => ({ sessionId: id, cwd: h.roleDir(instance), name: `x-${id}`, status, startedAt: started, pid: 1 });
const held = (id, who = 'builder-1', more = {}) => ({ id, status: 'in_progress', assignee: `dev@pc/${who}`, updated_at: iso(NOW - 90 * MIN), created_at: iso(NOW - 90 * MIN), ...more });
// a team whose roster was last written five weeks ago, by sessions that have ended
function team(beads = [held('ex-a')]) {
  const h = harness({ beads: Object.fromEntries(beads.map((b) => [b.id, b])) });
  for (const i of [DM, 'builder-1']) RO.registerInstance(h.root, { instance: i, session_id: `old-${i}`, host: 'pc', model: 'sonnet', role_dir: h.roleDir(i), plugin_version: '0.1.0', now: iso(NOW - 35 * 24 * H) });
  return h;
}
const store = (h) => { const b = Object.values(h.db().issues); return { list: () => b, ready: () => b.filter((x) => x.status === 'open'), show: (id) => b.find((x) => x.id === id) || null, update: () => {} }; };
const check = (h, live, more = {}) => WD.read(h.root, { bd: store(h), now: iso(NOW), live, installed: true, team: require('./lib/manifest.js').loadManifest(h.root).team, ...more });
const lines = (r) => watchdog.checkLines(r).join('\n');
const parts = (r) => (r.unreadableParts || []).join('\n');

test('a role that took a turn is not called idle, though it never registered; a truly idle one with work is, by its real time', () => {
  const h = team();
  wrote(h, 'builder-1', 'old-builder-1', NOW - 35 * 24 * H);
  wrote(h, 'builder-1', 'new', NOW - 3 * MIN);
  assert.deepEqual(check(h, [open(h, 'builder-1', 'new')]).stalls, []);
  assert.deepEqual(check(h, undefined).stalls, [], 'nor where nobody listed the open sessions: its newest transcript says so');
  wrote(h, 'builder-1', 'new', NOW - 40 * MIN);
  const r = check(h, [open(h, 'builder-1', 'new')]);
  assert.deepEqual(r.stalls.map((s) => s.key), ['assigned:ex-a']);
  assert.match(r.stalls[0].line, /ex-a is with builder-1, whose session has been quiet for 40 min\./);
  assert.equal(r.sessions.find((s) => s.instance === 'builder-1').session, 'new', 'a wake reaches the session that runs');
  // in its product checkout, and with no roster at all
  fs.rmSync(path.join(h.root, RO.ROSTER_REL));
  wrote(h, 'builder-1', 'newer', NOW - 2 * MIN, undefined, 'product');
  assert.deepEqual(check(h, undefined).stalls, []);
});

test('a restarted role is read by its new session: not the old one\'s limit, model or version, and with no turn yet by its start', () => {
  const h = team();
  const limit = { type: 'assistant', timestamp: iso(NOW - H), isApiErrorMessage: true, error: 'rate_limit', message: { content: [] } };
  wrote(h, 'builder-1', 'old-builder-1', NOW - H, [limit]);
  const s = (live) => WD.sessions(h.root, { live, now: iso(NOW) }).find((x) => x.instance === 'builder-1');
  assert.ok(s([open(h, 'builder-1', 'old-builder-1')]).limit, 'the old one, while it runs');
  const n = s([open(h, 'builder-1', 'new', 'idle', NOW - 4 * MIN)]);
  assert.deepEqual([n.session, n.limit, n.pluginVersion, n.unread, n.lastActive], ['new', null, null, null, NOW - 4 * MIN]);
  assert.deepEqual(check(h, [open(h, 'builder-1', 'new', 'idle', NOW - 4 * MIN)]).stalls, []);
  const e = RO.current(h.root, { live: [open(h, 'builder-1', 'new')] }).instances['builder-1'];
  assert.deepEqual([e.session_id, e.model, e.plugin_version, e.registered], ['new', undefined, undefined, false]);
  assert.equal(RO.readRoster(h.root).instances['builder-1'].session_id, 'old-builder-1', 'a reader writes nothing');
});

test('a role in a turn, waiting for a run it left in the background, or for the owner\'s answer is not called idle', () => {
  const h = team();
  const at = NOW - 40 * MIN;
  const quiet = (rows, status = 'idle') => { wrote(h, 'builder-1', 'new', at, rows); return check(h, [open(h, 'builder-1', 'new', status)]).stalls.length === 0; };
  assert.equal(quiet([say(at)]), false);
  assert.equal(quiet([say(at)], 'busy'), true, 'a long command writes nothing while it runs');
  assert.equal(quiet([say(at)], 'waiting'), true);
  assert.equal(quiet([use(at, 'q1', 'AskUserQuestion', { questions: [] })]), true);
  const answer = { type: 'user', timestamp: iso(at), message: { content: [{ type: 'tool_result', tool_use_id: 'q1' }] } };
  assert.equal(quiet([use(at, 'q1', 'AskUserQuestion', { questions: [] }), answer]), false, 'the owner has answered');
  const run = (timeout) => [use(at, 't1', 'Bash', { command: 'suite', run_in_background: true, timeout }), { type: 'user', timestamp: iso(at), toolUseResult: { backgroundTaskId: 'b1' }, message: { content: [{ type: 'tool_result', tool_use_id: 't1' }] } }];
  assert.equal(quiet(run(H)), true);
  assert.equal(quiet(run(30 * MIN)), false, 'past its own time limit it holds nobody back');
  const ended = { type: 'user', timestamp: iso(at), message: { content: '<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>t1</tool-use-id>\n<status>completed</status>' } };
  assert.equal(quiet([...run(H), ended]), false);
  // a session that ended with its question or its run open waits for nobody
  wrote(h, 'builder-1', 'new', at, [use(at, 'q1', 'AskUserQuestion', { questions: [] }), ...run(H)]);
  assert.equal(check(h, []).stalls.length, 1);
  assert.equal(check(h, undefined).stalls.length, 0, 'where nobody listed the sessions, it may still run');
  // waiting for its own reviewer is work
  const f = wrote(h, 'builder-1', 'new', at);
  fs.mkdirSync(path.join(f.replace('.jsonl', ''), 'subagents'), { recursive: true });
  const sub = path.join(f.replace('.jsonl', ''), 'subagents', 'agent-1.jsonl');
  fs.writeFileSync(sub, '{}\n');
  fs.utimesSync(sub, (NOW - MIN) / 1000, (NOW - MIN) / 1000);
  assert.equal(check(h, [open(h, 'builder-1', 'new')]).stalls.length, 0);
});

test('what could not be read is said: the role is called neither idle nor fine, and nobody is woken on it', () => {
  const h = team();
  const f = wrote(h, 'builder-1', 'new', NOW - 40 * MIN);
  let r = check(h, null);
  assert.deepEqual(r.stalls, []);
  assert.match(lines(r), /^Unreadable: what .*builder-1.* did last \(the open sessions could not be listed \(claude agents --json\)\); a stall waiting on it is not known\.$/m);
  assert.doesNotMatch(lines(r), /No stall/);
  // the same for a transcript that cannot be read, and for a running session with none
  r = check(h, [open(h, 'builder-1', 'new')], { rows: (x) => (x === f ? null : []) });
  assert.deepEqual([r.stalls, parts(r)], [[], 'what builder-1 did last (its transcript could not be read)']);
  fs.rmSync(path.dirname(f), { recursive: true });
  r = check(h, [open(h, 'builder-1', 'new')]);
  assert.deepEqual([r.stalls, parts(r)], [[], 'what builder-1 did last (its session runs, and no transcript of it was found)']);
  // the Delivery Manager's pass neither restarts it nor calls it at work
  const p = RW.pass(RW.read(h.root, { bd: store(h), now: iso(NOW + 3 * H), live: null }));
  const b = p.instances.find((x) => x.instance === 'builder-1');
  assert.equal(b.running, false);
  assert.equal(b.action, undefined, 'it is not restarted on a guess');
  assert.match(RW.lines(p).join('\n'), /builder-1: running not known \(the open sessions could not be listed/);
  // nor by any other rule: work unmoved past the stall limit, a pull request for the Delivery Manager, an idle builder's next item
  const g = team([held('ex-old', 'builder-1', { updated_at: iso(NOW - 9 * H), created_at: iso(NOW - 9 * H) }), held('ex-pr', 'nobody', { status: 'open' }), { id: 'ex-new', status: 'open', labels: ['story'], created_at: iso(NOW - H), updated_at: iso(NOW - H) }]);
  RO.registerInstance(g.root, { instance: 'builder-2', session_id: 'b2', host: 'pc', model: 'sonnet', role_dir: g.roleDir('builder-2'), now: iso(NOW - 9 * H) });
  require('./lib/reviews.js').append(g.root, 1, { type: 'request', at: iso(NOW - 24 * H), by: DM, head: 'a'.repeat(40), beads: ['ex-pr'], owner: 'builder-1' }, { instance: DM });
  const kinds = (live) => check(g, live, { pulls: new Set([1]) }).stalls.map((s) => s.kind).sort();
  assert.deepEqual(kinds([]), ['manager', 'quiet', 'unclaimed']);
  assert.deepEqual(kinds(null), []);
  // a turn just taken is known without the list
  wrote(h, 'builder-1', 'new', NOW - 2 * MIN);
  assert.doesNotMatch(parts(check(h, null)), /builder-1/);
});

test('a closed pull request is no work; where GitHub cannot be read that is said, and nothing is guessed', () => {
  const R = require('./lib/reviews.js');
  const h = team([held('ex-1', 'builder-1', { status: 'open' }), held('ex-2', 'builder-1', { status: 'open' }), held('ex-3', 'builder-1', { status: 'closed' })]);
  wrote(h, 'builder-1', 'new', NOW - MIN);
  wrote(h, DM, 'dm', NOW - 40 * MIN);
  const row = (pr, type, more) => R.append(h.root, pr, { type, at: iso(NOW - 24 * H), by: DM, head: 'a'.repeat(40), ...more }, { instance: DM });
  for (const [pr, bead] of [[1, 'ex-1'], [2, 'ex-2'], [3, 'ex-3']]) row(pr, 'request', { beads: [bead], owner: 'builder-1' });
  row(2, 'sent-back', { owners: ['builder-1'], reason: 'changes' });
  const states = Object.fromEntries(R.listPrs(h.root).map((n) => [n, R.stateOf(R.read(h.root, n).rows, null)]));
  assert.deepEqual(states, { 1: 'waiting', 2: 'sent-back', 3: 'waiting' }, 'the rows as the test means them');
  const asked = [];
  const github = (...nums) => (repo) => { asked.push(repo); return new Set(nums); };
  const prs = (r) => r.stalls.map((s) => s.key.split(':').slice(0, 2).join(':')).filter((k) => /^(manager|review):/.test(k));
  const run = (pulls) => check(h, [open(h, 'builder-1', 'new'), open(h, DM, 'dm')], { pulls });
  assert.deepEqual(prs(run(github(1, 2))), ['manager:1', 'review:2']);
  assert.equal(asked.length, 1, 'GitHub is asked once a pass');
  assert.deepEqual(prs(run(github())), []);
  const r = run(() => ({ unavailable: 'no answer' }));
  assert.deepEqual(prs(r), []);
  assert.match(lines(r), /^Unreadable: whether PR 1, 2 are still open \(no answer\); a stall waiting on it is not known\.$/m);
  const pass = (pulls) => RW.lines(RW.pass(RW.read(h.root, { bd: store(h), now: iso(NOW), live: [], pulls }))).join('\n');
  assert.match(pass(github(1, 2)), /PR 1 \(ex-1\) is waiting/);
  assert.doesNotMatch(pass(github()), /PR \d/);
  assert.match(pass(() => ({ unavailable: 'no answer' })), /Unreadable: whether PR 1, 2 are still open \(no answer\)/);
  // the item under review is not said to wait for a review nobody could look up
  h.setBead('ex-1', (b) => { Object.assign(b, { status: 'in_progress', updated_at: iso(NOW - 9 * H), created_at: iso(NOW - 9 * H) }); });
  const reviewing = (pulls) => run(pulls).stalls.some((s) => s.key === 'reviewing:ex-1');
  assert.deepEqual([reviewing(github(1, 2)), reviewing(() => ({ unavailable: 'no answer' }))], [true, false]);
  // no review in question, no request
  asked.length = 0;
  h.setBead('ex-1', (b) => { b.status = 'closed'; });
  h.setBead('ex-2', (b) => { b.status = 'closed'; });
  run(github());
  assert.deepEqual(asked, []);
});

test('the open pull requests are read from GitHub in one request, or the reason is given', () => {
  const P = require('./lib/gh-pr.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-'));
  const was = { ...process.env };
  Object.assign(process.env, { PATH: `${path.join(__dirname, 'testing')}${path.delimiter}${process.env.PATH}`, GH_FAKE_STORE: path.join(dir, 's.json'), GH_FAKE_LOG: path.join(dir, 'log') });
  try {
    assert.match(P.openPulls('acme/app').unavailable, /not logged in/);
    fs.writeFileSync(process.env.GH_FAKE_STORE, JSON.stringify({ repo: 'acme/app', prs: { 1: { state: 'OPEN' }, 2: { state: 'CLOSED' }, 3: { state: 'MERGED' } } }));
    assert.deepEqual([...P.openPulls('acme/app')], [1]);
    assert.equal(fs.readFileSync(process.env.GH_FAKE_LOG, 'utf8').trim().split('\n').length, 1);
    assert.match(P.openPulls(null).unavailable, /the product repository is not known/);
  } finally { process.env = was; }
});

test('a deployed item without criteria is named to the Product Manager, and no reality check of it is asked for', () => {
  const dep = (id, metadata) => held(id, 'builder-1', { status: 'open', type: 'bug', labels: ['state-merged', 'state-deployed'], metadata: { deployed_sha: 'a'.repeat(40), ...metadata } });
  const h = team([dep('ex-bare'), dep('ex-good', { criteria: ['it answers'] })]);
  for (const bead of ['ex-bare', 'ex-good']) HO.queue(h.root, { bead, step: 'check', to: DM, sha: 'a'.repeat(40), at: iso(NOW - H) });
  let r = check(h, []);
  assert.deepEqual(r.stalls.filter((s) => ['criteria', 'handoff'].includes(s.kind)).map((s) => [s.kind, s.bead, s.target]), [['criteria', 'ex-bare', 'product-manager'], ['handoff', 'ex-good', DM]]);
  // told once a day while it lasts, and the check is still handed over once it has criteria
  const only = { ...r, stalls: r.stalls.filter((s) => s.kind === 'criteria') };
  const wakes = (t) => WD.plan(only, { root: h.root, now: iso(t), alive: () => false }).wakes.length;
  assert.equal(wakes(NOW), 1);
  WD.log(h.root, { type: 'wake', at: iso(NOW), instance: 'product-manager', keys: ['criteria:ex-bare'], pid: 0 });
  assert.deepEqual([wakes(NOW + 5 * H), wakes(NOW + 25 * H)], [0, 1]);
  const pass = RW.lines(RW.pass(RW.read(h.root, { bd: store(h), now: iso(NOW), live: [] }))).join('\n');
  assert.match(pass, /ex-bare: deployed; it has no criteria, so no reality check can be planned: ask product-manager to write them/);
  assert.match(pass, /ex-good: deployed; dispatch its reality check/);
  h.setBead('ex-bare', (b) => { b.description = 'Broken.\n\nDone when: it answers.'; });
  r = check(h, []);
  assert.deepEqual(r.stalls.filter((s) => s.bead === 'ex-bare').map((s) => s.kind), ['handoff']);
});

test('nobody is woken twice for the same work: a role that took its turn is told again only past the stall limit; one that took none sooner', () => {
  const h = team();
  const passes = (turn) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-'));
    const at = [];
    for (let m = 0; m <= 360; m += 15) {
      const res = { stalls: [{ kind: 'assigned', key: 'assigned:ex-a', target: 'builder-1', due: true, line: 'x', prompt: 'y' }], sessions: [{ instance: 'builder-1', lastTurn: turn(at) }] };
      if (!WD.plan(res, { root, now: iso(NOW + m * MIN), alive: () => false }).wakes.length) continue;
      WD.log(root, { type: 'wake', at: iso(NOW + m * MIN), instance: 'builder-1', keys: ['assigned:ex-a'], pid: 0 });
      at.push(m);
    }
    return at;
  };
  assert.deepEqual(passes((at) => (at.length ? NOW + at[at.length - 1] * MIN + MIN : -Infinity)), [0, 120, 360]);
  assert.deepEqual(passes(() => -Infinity).slice(0, 3), [0, 15, 30]);
  // its own turn, hours after a wake, is activity: a wake of weeks ago does not make it silent since then
  WD.log(h.root, { type: 'wake', at: iso(NOW - 20 * 24 * H), instance: 'builder-1', keys: ['assigned:ex-a'], pid: 0 });
  h.setBead('ex-a', (b) => { b.updated_at = b.created_at = iso(NOW - 20 * 24 * H); });
  wrote(h, 'builder-1', 'new', NOW - 5 * MIN);
  assert.deepEqual(check(h, [open(h, 'builder-1', 'new')]).stalls, []);
  // nor is a role in a turn, though it was woken for that work within the hour
  WD.log(h.root, { type: 'wake', at: iso(NOW - H), instance: 'builder-1', keys: ['assigned:ex-a'], pid: 0 });
  assert.deepEqual(check(h, [open(h, 'builder-1', 'new', 'busy')]).stalls, []);
  wrote(h, 'builder-1', 'new', NOW - 5 * H);
  assert.match(check(h, [open(h, 'builder-1', 'new')]).stalls[0].line, /^Stalled: ex-a is in progress with builder-1, and nothing has moved for 5\.0 h/);
});

test('an idle session that worked within the stall limit is no stale holder, though the roster names another; an unread one is never stopped', () => {
  const h = team();
  const live = [open(h, 'builder-1', 'new')];
  const stale = () => OS.staleHolder('builder-1', { roleDir: h.roleDir('builder-1'), live, roster: RO.current(h.root, { live }).instances, staleMs: 2 * H, now: NOW });
  assert.equal(stale(), null, 'no transcript found: not known');
  wrote(h, 'builder-1', 'new', NOW - H);
  assert.equal(stale(), null);
  wrote(h, 'builder-1', 'new', NOW - 3 * H);
  assert.equal(stale().sessionId, 'new');
});

test('the readers of the roster see the running session: team status, the spending report and the claims', () => {
  const h = team();
  wrote(h, 'builder-1', 'new', NOW - 5 * MIN);
  const live = [open(h, 'builder-1', 'new')];
  const s = require('./team-status.js').teamStatus(h.root, { now: iso(NOW), open: live, bdCheck: () => false, places: [] });
  const row = s.rows.find((r) => r.instance === 'builder-1');
  assert.deepEqual([row.state, row.session_id, row.model], ['live', 'new', 'not recorded']);
  assert.ok(!s.drift.wrong_model.some((x) => x.instance === 'builder-1'), 'the model of an ended session says nothing of this one');
  assert.ok(require('./lib/usage.js').transcriptFiles(h.root).some((f) => f.endsWith('new.jsonl')));
  const CG = require('./lib/claim-gate.js');
  assert.deepEqual(CG.liveClaim({ ...held('ex-a'), started_at: iso(NOW - 9 * H), updated_at: iso(NOW - 9 * H) }, { root: h.root, team: s.team || require('./lib/manifest.js').loadManifest(h.root).team, now: NOW }), { holder: 'builder-1', minutes: 5 });
});

test('check says in one line whether the automatic job is alive and what its last pass did', () => {
  const h = team([]);
  const deps = { cwd: h.root, env: { ...process.env, DELIVERY_ROLE: '' }, now: iso(NOW), live: [], bd: store(h), sweep: () => ({ removed: [], failed: [] }), hostUnit: false, revive: () => [], autoUp: () => [] };
  assert.match(watchdog.main(['check'], deps).out, /^The automatic job is not installed here, so it wakes nobody\.$/m);
  WD.ensureDir(h.root);
  fs.writeFileSync(path.join(h.root, WD.REL, 'installed.json'), JSON.stringify({ kind: 'cron' }));
  assert.match(watchdog.main(['check'], deps).out, /^The automatic job is installed and has not finished a pass yet\.$/m);
  watchdog.main(['run'], deps);
  assert.match(watchdog.main(['check'], deps).out, /^The automatic job last ran at 2026-11-20 12:00 \S+ and woke nobody \(0 waiting, 0 not readable\)\.$/m);
});

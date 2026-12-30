// The watchdog reads who works from this host, not from what sessions registered weeks ago (459t.29).
require('./testing/role-env.js').clearRoleEnv();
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
  // after a restart Claude Code names the run it lost by neither tag
  const lost = { type: 'user', timestamp: iso(at), message: { content: '<task-notification>\n<status>stopped</status>\n<summary>The container running this session was restarted before background work reported back: "suite" (task b1).</summary>' } };
  assert.equal(quiet([...run(H), lost]), false);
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
  // that the pull request waits is known without the sessions: it is said, nobody is woken for it, and no stall is recorded
  assert.deepEqual(kinds(null), ['manager']);
  const waits = check(g, null, { pulls: new Set([1]) });
  assert.match(lines(waits), /^Waiting on the Delivery Manager: PR 1 waits for its independent review; whether its session works could not be read\.$/m);
  assert.doesNotMatch(waits.stalls[0].plain, /stopped|restarted/);
  assert.deepEqual(WD.plan(waits, { root: g.root, now: iso(NOW), alive: () => false }), { wakes: [], waiting: [], held: [] });
  WD.recordAll(g.root, waits, [], { now: iso(NOW) });
  assert.deepEqual(require('./lib/warnings.js').list(g.root), []);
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

test('a pull request pushed to after it was sent back waits for a review of its new head, not for its builder', () => {
  const R = require('./lib/reviews.js');
  const h = team([held('ex-1', 'builder-1', { updated_at: iso(NOW - 9 * H), created_at: iso(NOW - 9 * H) })]);
  wrote(h, 'builder-1', 'new', NOW - 40 * MIN);
  wrote(h, DM, 'dm', NOW - 40 * MIN);
  const row = (type, more) => R.append(h.root, 1, { type, at: iso(NOW - 24 * H), by: DM, head: 'a'.repeat(40), ...more }, { instance: DM });
  row('request', { beads: ['ex-1'], owner: 'builder-1' });
  row('sent-back', { owners: ['builder-1'], reason: 'changes' });
  const run = (head) => check(h, [open(h, 'builder-1', 'new'), open(h, DM, 'dm')], { pulls: new Map([[1, head]]) });
  const told = (r) => r.stalls.map((s) => [s.kind, s.target]).filter(([k]) => ['review', 'manager'].includes(k));
  for (const same of ['a'.repeat(40), null]) assert.deepEqual(told(run(same)), [['review', 'builder-1']], 'the head sent back, or one not known: the builder\'s');
  const r = run('b'.repeat(40));
  assert.deepEqual(told(r), [['manager', DM]]);
  assert.match(lines(r), /^Waiting on the Delivery Manager: PR 1 was sent back, has new commits since and waits for a review of them, and its session/m);
  assert.match(r.stalls.find((s) => s.kind === 'manager').prompt, /ask for a review of its new head \(review\.js request 1\)/);
  assert.deepEqual(r.stalls.filter((s) => s.target === 'builder-1'), [], 'its builder is not woken for it');
  const pass = (head) => RW.pass(RW.read(h.root, { bd: store(h), now: iso(NOW), live: [], pulls: new Map([[1, head]]) }));
  assert.match(RW.lines(pass('b'.repeat(40))).join('\n'), /PR 1 \(ex-1\) is stale: ask for a review of its new head/);
  assert.deepEqual(pass('b'.repeat(40)).instances[0].onDm, ['ex-1']);
  assert.deepEqual(pass('a'.repeat(40)).instances[0].onDm, []);
});

test('the open pull requests are read from GitHub in one request, or the reason is given', () => {
  const P = require('./lib/gh-pr.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-'));
  const was = { ...process.env };
  Object.assign(process.env, { PATH: `${path.join(__dirname, 'testing')}${path.delimiter}${process.env.PATH}`, GH_FAKE_STORE: path.join(dir, 's.json'), GH_FAKE_LOG: path.join(dir, 'log') });
  try {
    assert.match(P.openPulls('acme/app').unavailable, /not logged in/);
    fs.writeFileSync(process.env.GH_FAKE_STORE, JSON.stringify({ repo: 'acme/app', prs: { 1: { state: 'OPEN', headRefOid: 'b'.repeat(40) }, 2: { state: 'CLOSED' }, 3: { state: 'MERGED' }, 4: { state: 'OPEN' } } }));
    assert.deepEqual([...P.openPulls('acme/app')], [[1, 'b'.repeat(40)], [4, null]], 'each with its head, null where none is known');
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

test('a group marked as deployed with open items under it is asked for no criteria', () => {
  const group = held('ex-group', 'builder-1', { status: 'open', type: 'epic', labels: ['state-merged', 'state-deployed'], metadata: { deployed_sha: 'a'.repeat(40) } });
  const under = held('ex-part', 'builder-1', { status: 'open', parent: 'ex-group' });
  const h = team([group, under]);
  HO.queue(h.root, { bead: 'ex-group', step: 'check', to: DM, sha: 'a'.repeat(40), at: iso(NOW - H) });
  assert.deepEqual(check(h, []).stalls.filter((s) => s.bead === 'ex-group' && ['criteria', 'handoff'].includes(s.kind)), []);
  const pass = RW.lines(RW.pass(RW.read(h.root, { bd: store(h), now: iso(NOW), live: [] }))).join('\n');
  assert.doesNotMatch(pass, /ex-group.*criteria/);
  assert.match(pass, /ex-group: deployed; it is a group with open items under it/);
  // nor is a deploy asked for, handed over or quiet for days
  h.setBead('ex-group', (b) => { b.status = 'in_progress'; b.labels = ['state-merged']; b.metadata = {}; });
  HO.queue(h.root, { bead: 'ex-group', step: 'deploy', to: DM, pr: '3', sha: 'a'.repeat(40), at: iso(NOW - H) });
  assert.deepEqual(check(h, []).stalls.filter((s) => s.bead === 'ex-group' && ['quiet', 'handoff'].includes(s.kind)), []);
  assert.doesNotMatch(RW.lines(RW.pass(RW.read(h.root, { bd: store(h), now: iso(NOW), live: [] }))).join('\n'), /ex-group.*deploy it and record it/);
  h.setBead('ex-group', (b) => { b.status = 'open'; b.labels = ['state-merged', 'state-deployed']; b.metadata = { deployed_sha: 'a'.repeat(40) }; });
  // every item under it closed: it is a bead like any other again
  h.setBead('ex-part', (b) => { b.status = 'closed'; });
  assert.deepEqual(check(h, []).stalls.filter((s) => s.bead === 'ex-group').map((s) => s.kind), ['criteria']);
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
  // the first two wakes missed, the third taken: 2 hours, then 4, not 8 at once
  assert.deepEqual(passes((at) => (at.length > 2 ? NOW + at[at.length - 1] * MIN + MIN : -Infinity)).slice(0, 4), [0, 15, 30, 150]);
  // its own turn, hours after a wake, is activity: a wake of weeks ago does not make it silent since then
  WD.log(h.root, { type: 'wake', at: iso(NOW - 20 * 24 * H), instance: 'builder-1', keys: ['assigned:ex-a'], pid: 0 });
  h.setBead('ex-a', (b) => { b.updated_at = b.created_at = iso(NOW - 20 * 24 * H); });
  wrote(h, 'builder-1', 'new', NOW - 5 * MIN);
  const kinds = (status) => check(h, [open(h, 'builder-1', 'new', status)]).stalls.map((s) => s.kind);
  assert.deepEqual(kinds(), ['unmoved'], 'said, and it wakes nobody');
  // nor is a role in a turn, though it was woken for that work within the hour
  WD.log(h.root, { type: 'wake', at: iso(NOW - H), instance: 'builder-1', keys: ['assigned:ex-a'], pid: 0 });
  assert.deepEqual(kinds('busy'), ['unmoved']);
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
  assert.match(watchdog.main(['check'], deps).out, /^The automatic job is installed\. No pass recorded yet\.$/m);
  watchdog.main(['run'], deps);
  assert.match(watchdog.main(['check'], deps).out, /^The automatic job last ran at 2026-11-20 12:00 \S+ and woke nobody \(0 waiting, 0 not readable\)\.$/m);
});

test('the pass moves no work away from a builder that is at work or waits for an answer, though its item has not moved', () => {
  const old = { updated_at: iso(NOW - 3 * H), created_at: iso(NOW - 9 * H) };
  const h = team([held('ex-a', 'builder-1', old)]);
  const pass = (at, status) => {
    wrote(h, 'builder-1', 'new', at);
    wrote(h, 'builder-2', 'b2', NOW - H);
    const p = RW.pass(RW.read(h.root, { bd: store(h), now: iso(NOW), live: [open(h, 'builder-1', 'new', status, NOW - 90 * H), open(h, 'builder-2', 'b2')] }));
    return { action: (p.instances[0].action || {}).kind || null, lines: RW.lines(p).join('\n') };
  };
  assert.equal(pass(NOW - MIN, 'busy').action, null);
  assert.equal(pass(NOW - 30 * MIN, 'busy').action, null, 'a long command writes nothing meanwhile');
  assert.equal(pass(NOW - 3 * MIN, 'idle').action, null, 'between two turns');
  assert.equal(pass(NOW - H, 'idle').action, 'restart', 'one that stopped is still acted on');
  const w = pass(NOW - 30 * H, 'waiting');
  assert.equal(w.action, null);
  assert.match(w.lines, /builder-1: running yes, has waited 30\.0 h for an answer, moving once it is answered/);
  // nor for wakes that found nothing to do meanwhile
  for (const m of [50, 40, 30]) WD.log(h.root, { type: 'wake', at: iso(NOW - m * MIN), instance: 'builder-1', keys: ['assigned:ex-a'], pid: 0 });
  assert.deepEqual([pass(NOW - MIN, 'busy').action, pass(NOW - 3 * H, 'waiting').action], [null, null]);
});

test('a role that has waited past the stall limit for an answer is said, never read as moving work, and nobody is woken or recorded', () => {
  const h = team([held('ex-a', 'builder-1', { updated_at: iso(NOW - 40 * H), created_at: iso(NOW - 40 * H) }), held('ex-pr', 'nobody', { status: 'open' })]);
  require('./lib/reviews.js').append(h.root, 1, { type: 'request', at: iso(NOW - 24 * H), by: DM, head: 'a'.repeat(40), beads: ['ex-pr'], owner: 'builder-2' }, { instance: DM });
  const run = (hours, dm) => {
    wrote(h, 'builder-1', 'new', NOW - hours * H);
    wrote(h, DM, 'dm', dm ? NOW - dm * H : NOW - MIN);
    return check(h, [open(h, 'builder-1', 'new', 'waiting', NOW - 90 * H), open(h, DM, 'dm', dm ? 'waiting' : 'idle', NOW - 90 * H)], { pulls: new Set([1]) });
  };
  assert.deepEqual(run(1).stalls, []);
  for (const [hours, text] of [[3, '3.0'], [30, '30.0']]) assert.equal(lines(run(hours)), `Waiting for an answer: builder-1 has waited ${text} h for an answer in its session; ex-a waits with it.`);
  const r = run(3, 20);
  assert.match(lines(r), /^Waiting for an answer: delivery-lead has waited 20\.0 h for an answer in its session\.$/m);
  assert.match(lines(r), /^Waiting on the Delivery Manager: PR 1 waits for its independent review; its session waits for an answer itself\.$/m);
  assert.doesNotMatch(lines(r), /No stall/);
  assert.deepEqual(WD.plan(r, { root: h.root, now: iso(NOW), alive: () => false }), { wakes: [], waiting: [], held: [] });
  WD.recordAll(h.root, r, [], { now: iso(NOW) });
  assert.deepEqual(require('./lib/warnings.js').list(h.root), []);
});

test('the team status says what could not be read: the open sessions, GitHub', () => {
  const h = team([held('ex-pr', 'builder-1', { status: 'open' })]);
  wrote(h, 'builder-1', 'new', NOW - 40 * MIN);
  require('./lib/reviews.js').append(h.root, 1, { type: 'request', at: iso(NOW - 24 * H), by: DM, head: 'a'.repeat(40), beads: ['ex-pr'], owner: 'builder-1' }, { instance: DM });
  const TS = require('./team-status.js');
  const s = TS.teamStatus(h.root, { now: iso(NOW), open: null, bdCheck: () => true, bd: store(h), store: store(h), idleBd: store(h), places: [] });
  const text = TS.renderStatus(s, h.root);
  assert.match(text, /^Unreadable: what .*builder-1.* did last \(the open sessions could not be listed/m);
  assert.match(text, /^Unreadable: whether PR 1 is still open \(/m);
});

test('a session started in a subfolder of its role is read by its own transcript', () => {
  const h = team();
  wrote(h, 'builder-1', 'before', NOW - 9 * H);
  wrote(h, 'builder-1', 'new', NOW - MIN, undefined, 'product/web');
  const s = { ...open(h, 'builder-1', 'new'), cwd: path.join(h.roleDir('builder-1'), 'product', 'web') };
  assert.deepEqual(check(h, [s]).stalls, []);
  const e = RO.current(h.root, { live: [s] }).instances['builder-1'];
  assert.deepEqual([e.session_id, e.last_seen, e.unread], ['new', iso(NOW - MIN), undefined]);
});

test('no test file reaches the claude of the machine: a stand-in is first on its PATH, and once', () => {
  const RE = require('./testing/role-env.js');
  const was = process.env.PATH;
  RE.clearRoleEnv();
  assert.equal(process.env.PATH, was);
  assert.equal(was.split(path.delimiter)[0], path.join(__dirname, 'testing', 'bin'));
  assert.deepEqual(watchdog.liveSessions('claude', process.env), []);
});

test('the stand-ins refuse what no test meant: a filter gh is not asked with, and a start of claude', () => {
  const { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stand-'));
  const store = path.join(dir, 's.json');
  fs.writeFileSync(store, JSON.stringify({ repo: 'acme/app', prs: { 1: { state: 'OPEN', headRefOid: 'b'.repeat(40) }, 2: { state: 'MERGED', mergeCommit: { oid: 'c'.repeat(40) } } } }));
  const run = (bin, args, env = {}) => spawnSync(path.join(__dirname, 'testing', bin), args, { encoding: 'utf8', env: { ...process.env, GH_FAKE_STORE: store, ...env } });
  // what gh prints of a filter whose backslashes were lost is the text of it: it never passes for the answer
  const pulls = ['api', 'repos/acme/app/pulls?state=open&per_page=100'];
  for (const args of [[...pulls, '--jq', '.[] | "(.number) (.head.sha)"'], ['pr', 'view', '1', '-R', 'acme/app', '--json', 'state', '-q', '.state'], ['pr', 'list', '-R', 'acme/app', '--jq=.[].number'], ['run', 'list', '-R', 'acme/app', '--jq', '.'], [...pulls, '--template', '{{.}}']]) {
    const r = run('gh', args);
    assert.deepEqual([r.status, r.stdout], [1, ''], args.join(' '));
    assert.match(r.stderr, /unknown filter/);
  }
  assert.equal(JSON.parse(run('gh', pulls).stdout)[0].head.sha, 'b'.repeat(40), 'without a filter, what GitHub sends');
  assert.equal(run('gh', ['api', 'repos/acme/app/pulls/2', '--jq', '.merge_commit_sha']).stdout, `${'c'.repeat(40)}\n`);
  const claude = (env) => run(path.join('bin', 'claude'), ['--resume', 'x', '-p', 'go'], env);
  const no = claude({});
  assert.deepEqual([no.status, no.stdout], [1, '']);
  assert.match(no.stderr, /no test expects this call/);
  assert.equal(claude({ FAKE_CLAUDE_LOG: path.join(dir, 'log') }).status, 0);
});

test('a role that goes on writing while its item says nothing is said past three times the stall limit, and nothing else is done', () => {
  const h = team();
  const run = (hours, at = NOW - MIN, status = 'idle') => {
    h.setBead('ex-a', (b) => { b.updated_at = b.created_at = iso(NOW - hours * H); });
    wrote(h, 'builder-1', 'new', at);
    wrote(h, 'builder-2', 'b2', NOW - MIN);
    const live = [open(h, 'builder-1', 'new', status, NOW - 90 * H), open(h, 'builder-2', 'b2')];
    return { r: check(h, live), p: RW.pass(RW.read(h.root, { bd: store(h), now: iso(NOW), live })) };
  };
  const said = /No step recorded: builder-1 is active, and ex-a has had no update for 7\.0 h\./;
  for (const status of ['idle', 'busy']) {
    const { r, p } = run(7, NOW - MIN, status);
    assert.match(lines(r), said);
    assert.match(RW.lines(p).join('\n'), said);
    assert.deepEqual([p.instances[0].action, p.instances[0].fails], [undefined, []]);
    assert.deepEqual(WD.plan(r, { root: h.root, now: iso(NOW), alive: () => false }).wakes, []);
    WD.recordAll(h.root, r, [], { now: iso(NOW) });
    assert.deepEqual(require('./lib/warnings.js').list(h.root), []);
  }
  const five = run(5);
  assert.deepEqual([five.r.stalls, five.p.instances[0].unmoved], [[], []]);
  // a role idle since a wake that changed nothing is not active: it is a stall, and it is woken again
  for (const m of [70, 100]) {
    const t = team();
    t.setBead('ex-a', (b) => { b.updated_at = b.created_at = iso(NOW - 9 * H); });
    WD.log(t.root, { type: 'wake', at: iso(NOW - m * MIN), instance: 'builder-1', keys: ['assigned:ex-a'], pid: 0 });
    wrote(t, 'builder-1', 'new', NOW - (m - 5) * MIN, [say(NOW - (m - 5) * MIN)]);
    const r = check(t, [open(t, 'builder-1', 'new', 'idle', NOW - 90 * H)]);
    assert.match(lines(r), /^Stalled: ex-a is in progress with builder-1/m, `${m} minutes`);
    assert.doesNotMatch(lines(r), /No step recorded/);
    assert.deepEqual(WD.plan(r, { root: t.root, now: iso(NOW), alive: () => false }).wakes.map((w) => w.target), ['builder-1'], `${m} minutes`);
  }
  // one that stopped is a stall, and one that waits for an answer has its own line: never both
  for (const [at, status, kind] of [[NOW - 7 * H, 'idle', 'quiet'], [NOW - 3 * H, 'waiting', 'waits'], [NOW - 40 * MIN, 'idle', 'assigned']]) assert.deepEqual(run(7, at, status).r.stalls.map((s) => s.kind), [kind]);
});

test('after an update a role is woken only where something waits for it; the others are one line together, and a session that is gone still shows', () => {
  const at = NOW - 15 * MIN;
  const cos = 'chief-of-staff';
  // the update restarted these at `at`; each has an open session with no turn since. more: what waits
  const after = ({ beads = [], sessions = {}, rows = {}, facts = {}, tell, quiet } = {}) => {
    const h = team(beads);
    if (tell) require('./lib/inbox.js').queue(h.root, { to: tell, from: 'x', summary: 's', message: 'look at this', at: iso(NOW - 5 * MIN), quiet });
    const live = [];
    for (const i of [DM, 'builder-1', 'builder-2', cos]) {
      fs.mkdirSync(h.roleDir(i), { recursive: true });
      require('./lib/team-revive.js').record(h.root, { type: 'restart', at: iso(at), instance: i, pid: 1, session_id: `session_${i}`, from: '0.1.0', to: '0.2.0', ...rows[i] });
      wrote(h, i, `s-${i}`, at + 6e3, [say(NOW - 9 * H)]);
      if (sessions[i] !== null) live.push(open(h, i, `s-${i}`, sessions[i] || 'idle', at + 4e3));
    }
    const r = check(h, live, facts);
    return { r, started: r.stalls.filter((s) => s.kind === 'started').map((s) => s.target), wakes: WD.plan(r, { root: h.root, now: iso(NOW), alive: () => false }).wakes, text: lines(r) };
  };
  const calm = (...who) => `Restarted with no turn since: ${who.join(', ')}. Nothing assigned to them can move now, no message is kept for them and no run of theirs was lost, so they are not woken.`;
  const none = after();
  assert.deepEqual([none.r.stalls, none.wakes], [[], []]);
  assert.equal(none.text, `No stall: work is moving.\n${calm(DM, 'builder-1', 'builder-2', cos)}`);
  // work it can move, a lost run, a message: that role alone, in one wake; the rest stay on the line
  const one = (o, who, also) => {
    const x = after(o);
    assert.deepEqual(x.wakes.map((w) => w.target), [who], x.text);
    assert.deepEqual(x.started, [who]);
    assert.equal(x.wakes[0].prompt.split('has had no turn yet').length, 2, 'told of its restart once');
    assert.match(x.wakes[0].prompt, also);
    assert.ok(x.text.endsWith(calm(...[DM, 'builder-1', 'builder-2', cos].filter((i) => i !== who))), x.text);
  };
  one({ beads: [held('ex-a')] }, 'builder-1', /ex-a is assigned to you and waiting/);
  one({ rows: { 'builder-1': { cut: ['Run the suite'] } } }, 'builder-1', /cut off what you had going in the background: Run the suite/);
  one({ tell: 'builder-2' }, 'builder-2', /look at this/);
  // what an earlier wake told a role comes again at its own pace, not at each update; a role that was down is told all
  const lead = (type, told) => { const r = WD.stalls({ now: iso(NOW), beads: [held('ex-a', 'builder-1', { notes: 'Blocked: waits for a key', updated_at: iso(NOW - 5 * H), created_at: iso(NOW - 5 * H) })], wakes: told ? [{ at: iso(NOW - 3 * H), keys: told }] : [], starts: [{ type, instance: DM, at: iso(at) }], sessions: [{ instance: DM, role: DM, open: 'idle', lastTurn: NOW - 2 * H, lastActive: at }] }); return [r.stalls.map((s) => s.kind), r.calm]; };
  const key = WD.stalls({ now: iso(NOW), beads: [held('ex-a', 'builder-1', { notes: 'Blocked: waits for a key', updated_at: iso(NOW - 5 * H), created_at: iso(NOW - 5 * H) })], sessions: [{ instance: DM, role: DM }] }).stalls[0].key;
  assert.match(key, /^blocked:ex-a:/);
  assert.deepEqual(lead('restart'), [['started', 'quiet'], undefined]);
  assert.deepEqual(lead('restart', [key]), [['quiet'], undefined], 'its own line says it, and the one line does not say that nothing waits');
  assert.deepEqual(lead('start', [key]), [['started', 'quiet'], undefined]);
  // work nobody can move, or that waits for its review, is nothing to wake its holder for
  assert.deepEqual(after({ beads: [held('ex-a', 'builder-1', { notes: `Blocked: waits for a key ${iso(NOW - 30 * MIN)}` })] }).started, []);
  // restarted minutes ago, so the rules that wait ten minutes are silent yet: what waits still counts
  const soon = (beads, ready = []) => WD.stalls({ now: iso(NOW), beads, ready, starts: [{ type: 'restart', instance: 'builder-1', at: iso(NOW - 5 * MIN) }], sessions: [{ instance: 'builder-1', role: 'builder', open: 'idle', lastTurn: NOW - H, lastActive: NOW - 5 * MIN }] });
  const story = { id: 'ex-s', status: 'open', labels: ['story'], updated_at: iso(NOW - H) };
  assert.deepEqual(soon([held('ex-a')]).stalls.map((s) => s.kind), ['started']);
  assert.deepEqual(soon([story, held('ex-z', 'builder-9')], [story]).stalls.map((s) => s.kind), ['started']);
  assert.deepEqual(soon([held('ex-z', 'builder-9')]).stalls, []);
  // a session that ended at its start, and one nobody could look for, are told and handled as before
  const dead = after({ sessions: { 'builder-1': null } });
  assert.deepEqual([dead.started, dead.wakes.map((w) => w.target)], [['builder-1'], ['builder-1']]);
  assert.match(dead.text, /^Started with no turn: builder-1 was started by the team revive at .* and has done nothing since\.$/m);
  assert.ok(dead.text.endsWith(calm(DM, 'builder-2', cos)), dead.text);
  // one that is busy, or whose status is not known, keeps its own line: nobody can say that it only waits
  for (const status of ['busy', 'starting']) {
    const x = after({ sessions: { [cos]: status } });
    assert.deepEqual(x.started, [cos], status);
    assert.match(x.text, /^Started with no turn: chief-of-staff was started by the team revive at .* and has done nothing since\.$/m);
    assert.ok(x.text.endsWith(calm(DM, 'builder-1', 'builder-2')), x.text);
  }
  // a quiet message is no reason to wake a role, but its first turn is where it goes: the line never says that none is kept
  one({ tell: 'builder-2', quiet: true }, 'builder-2', /look at this/);
});

test('after an update a Reality Checker is woken for a ready check it may claim, asked for as its own; not for one it cannot, nor for a blocked one it holds', () => {
  const check = (id, more = {}) => ({ id, status: 'open', labels: ['reality-check'], updated_at: iso(NOW - H), created_at: iso(NOW - H), ...more });
  const RC = 'reality-checker';
  const run = ({ beads, ready = beads.filter((b) => b.status === 'open'), claimable, who = [RC] }) => {
    const r = WD.stalls({ now: iso(NOW), beads, ready, ...(claimable ? { claimable } : {}), starts: who.map((i) => ({ type: 'restart', instance: i, at: iso(NOW - 15 * MIN) })), sessions: who.map((i) => ({ instance: i, role: i.startsWith(RC) ? RC : 'builder', open: 'idle', lastTurn: NOW - 9 * H, lastActive: NOW - 15 * MIN })) });
    return r.stalls.filter((s) => s.kind === 'started').map((s) => s.target);
  };
  assert.deepEqual(run({ beads: [check('ex-c')] }), [RC]);
  assert.deepEqual(run({ beads: [check('ex-c')], who: ['builder-1'] }), [], 'a check is no work for a builder');
  const asked = [];
  assert.deepEqual(run({ beads: [check('ex-c'), check('ex-d')], claimable: (b, role) => { asked.push([b.id, role]); return b.id === 'ex-d'; } }), [RC]);
  assert.deepEqual(asked, [['ex-c', RC], ['ex-d', RC]]);
  for (const beads of [[], [check('ex-c', { assignee: 'dev@pc/other' })], [check('ex-c', { status: 'closed' })], [check('ex-c', { notes: `Blocked: waits for a key ${iso(NOW - 30 * MIN)}` })]]) assert.deepEqual(run({ beads }), [], JSON.stringify(beads));
  assert.deepEqual(run({ beads: [check('ex-c')], ready: [] }), [], 'one that waits on another item');
  assert.deepEqual(run({ beads: [check('ex-c')], claimable: () => false }), []);
  // holding one that cannot move, with another ready
  const stuck = check('ex-h', { status: 'in_progress', assignee: `dev@pc/${RC}`, notes: `Blocked: waits for a key ${iso(NOW - 30 * MIN)}` });
  assert.deepEqual(run({ beads: [stuck, check('ex-c')] }), [RC]);
  assert.deepEqual(run({ beads: [stuck] }), []);
  // one check is a reason for one of them
  assert.deepEqual(run({ beads: [check('ex-c')], who: [`${RC}-1`, `${RC}-2`] }), [`${RC}-1`]);
});

test('a second update before the role\'s next turn does not forget the run the first cut off', () => {
  const role = (starts, more = {}) => {
    const r = WD.stalls({ now: iso(NOW), beads: [], starts: starts.map(([min, cut, type = 'restart']) => ({ type, instance: DM, at: iso(NOW - min * MIN), ...(cut ? { cut } : {}) })), sessions: [{ instance: DM, role: DM, open: 'idle', lastTurn: NOW - 9 * H, lastActive: NOW - 15 * MIN, ...more }], ...(more.wakes ? { wakes: more.wakes } : {}) });
    return r.stalls.filter((s) => s.kind === 'started').map((s) => (/in the background: (.*?)\. Its result/.exec(s.prompt) || [])[1]);
  };
  assert.deepEqual(role([[40, ['Run the suite']], [15]]), ['Run the suite']);
  assert.deepEqual(role([[40, ['Run the suite']], [15, ['Watch the build']]]), ['Run the suite; Watch the build']);
  assert.deepEqual(role([[40, ['Run the suite'], 'start'], [15, ['Run the suite']]]), ['Run the suite'], 'named once');
  assert.deepEqual(role([[40, ['Run the suite']], [15]], { lastTurn: NOW - 30 * MIN }), [], 'it had a turn after that one');
  // with no turn to read: what a wake told it is not told again, nor one of days ago
  const none = { lastTurn: -Infinity };
  assert.deepEqual(role([[40, ['Run the suite']], [15]], none), ['Run the suite']);
  assert.deepEqual(role([[40, ['Run the suite']], [15]], { ...none, wakes: [{ at: iso(NOW - 35 * MIN), keys: [`started:${DM}:${iso(NOW - 40 * MIN)}`] }] }), []);
  assert.deepEqual(role([[72 * 60, ['Run the suite']], [15]], none), []);
});

test('the day\'s plan reads the same open sessions as check: a role with nothing waiting is no stall in it', async () => {
  const h = team([]);
  for (const i of [DM, 'chief-of-staff']) {
    fs.mkdirSync(h.roleDir(i), { recursive: true });
    require('./lib/team-revive.js').record(h.root, { type: 'restart', at: iso(NOW - 15 * MIN), instance: i, pid: 1, session_id: `session_${i}`, from: '0.1.0', to: '0.2.0' });
    wrote(h, i, `s-${i}`, NOW - 15 * MIN, [say(NOW - 9 * H)]);
  }
  const live = [DM, 'chief-of-staff'].map((i) => open(h, i, `s-${i}`, 'idle', NOW - 15 * MIN));
  assert.match(lines(check(h, live)), /^Restarted with no turn since: /m);
  const who = { root: h.root, team: require('./lib/manifest.js').loadManifest(h.root).team, roleId: 'chief-of-staff', instance: 'chief-of-staff' };
  const today = async (more) => { const r = await require('./plan.js').main(['today'], { who, bd: store(h), budget: { set: false }, ci: { red: false }, now: iso(NOW), ...more }); assert.equal(r.code, 0, r.out); return r.out; };
  assert.doesNotMatch(await today({ building: { live } }), /Started with no turn/);
  assert.match(await today({ building: { live: live.slice(0, 1) } }), /chief-of-staff was started by the team revive/, 'one that is not open is still a stall there');
});

test('whether a ready check may be claimed is asked for as the Reality Checker\'s, not as a builder\'s', () => {
  const RC = 'reality-checker';
  const shipped = { id: 'ex-s', title: 'S', status: 'in_progress', labels: ['story', 'state-deployed'], metadata: { deployed_sha: 'd478aa11' }, updated_at: iso(NOW - MIN), created_at: iso(NOW - H) };
  const h = team([shipped, { id: 'ex-c', title: 'Check S', status: 'open', parent: 'ex-s', labels: ['reality-check'], metadata: { reality_check_for: 'ex-s' }, updated_at: iso(NOW - H), created_at: iso(NOW - H) }]);
  fs.mkdirSync(h.roleDir(RC), { recursive: true });
  require('./lib/team-revive.js').record(h.root, { type: 'restart', at: iso(NOW - 15 * MIN), instance: RC, pid: 1, session_id: 'session_r', from: '0.1.0', to: '0.2.0' });
  wrote(h, RC, 's-r', NOW - 15 * MIN, [say(NOW - 9 * H)]);
  const r = check(h, [open(h, RC, 's-r', 'idle', NOW - 15 * MIN)], { ci: { red: true, since: iso(NOW - H) } });
  assert.deepEqual(r.stalls.filter((s) => s.kind === 'started').map((s) => s.target), [RC], lines(r));
});

test('an item whose records say deployed, with no state label, waits on the roles as a labelled one does', () => {
  const metadata = { merged_pr: '7', merged_at: iso(NOW - 9 * H), deployed_sha: 'a'.repeat(40), deployed_at: iso(NOW - 8 * H) };
  const old = { type: 'bug', labels: [], updated_at: iso(NOW - 8 * H), created_at: iso(NOW - 9 * H) };
  const h = team([held('ex-bare', 'builder-1', { ...old, metadata }),
    held('ex-good', 'builder-1', { ...old, metadata: { ...metadata, criteria: ['it answers'] } })]);
  const stalls = check(h, []).stalls.filter((s) => ['criteria', 'quiet'].includes(s.kind));
  assert.deepEqual(stalls.map((s) => [s.kind, s.bead, s.target]), [['criteria', 'ex-bare', 'product-manager'], ['quiet', 'ex-good', DM]]);
  assert.match(stalls[1].line, /^Waiting on evidence: ex-good is deployed /);
});

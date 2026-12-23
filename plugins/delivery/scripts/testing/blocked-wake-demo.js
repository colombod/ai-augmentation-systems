// scripts/testing/blocked-wake-demo.js — what the watchdog would wake for blocked work, on made-up projects in a
// temporary folder, one per case of criteria 1 to 8: each case's raw dry-run output under "== c<n>: <case>", then
// "c<n> result: ok" or "FAIL" for each criterion; exit 0 only when all are ok. It calls the watchdog's own read
// and its dry-run wake, the code behind `watchdog.js wake --dry-run`; the command itself refuses wake to a role
// session, which is where a check of this runs. No job is installed, no session started, no real project read.
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'blocked-wake-demo-'));
// the reads of the plugin's installs stay inside the made-up folder
process.env.CLAUDE_CONFIG_DIR = path.join(TMP, 'claude');
fs.mkdirSync(process.env.CLAUDE_CONFIG_DIR);

const WD = require('../lib/watchdog.js');
const RW = require('../lib/role-watch.js');
const { wake } = require('../watchdog.js');
const Q = require('../lib/owner-queue.js');
const { registerInstance } = require('../lib/roster.js');

const NOW = Date.parse('2026-11-07T12:00:00Z');
const H = 3600e3;
const iso = (t) => new Date(t).toISOString();
const DM = 'delivery-lead';
const B = 'builder-1';

// a made-up project: a team, its roster (the builder quiet 3 h, the manager 20 min) and its records
function project({ steps = [], messages = [], sentBack = false, handoff = false, started = false, review = null } = {}) {
  const root = fs.mkdtempSync(path.join(TMP, 'project-'));
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  for (const f of ['team.json', 'hosts.json']) fs.copyFileSync(path.join(__dirname, 'manifest', f), path.join(root, '.delivery', 'team', f));
  for (const [instance, quiet] of [[B, 3 * H], [DM, H / 3]]) {
    const roleDir = path.join(root, 'roles', instance);
    fs.mkdirSync(roleDir, { recursive: true });
    registerInstance(root, { instance, session_id: `sess-${instance}`, host: 'pc', model: 'sonnet', role_dir: roleDir, now: iso(NOW - quiet) });
  }
  for (const bead of steps) {
    const r = Q.add(root, { kind: 'signin', what: 'Sign in to the demo shop', where: 'demo.example', steps: 'Open demo.example and sign in', bead }, { instance: 'chief-of-staff', now: iso(NOW - 5 * H) });
    if (!r.ok) throw new Error(r.error);
  }
  for (const message of messages) require('../lib/inbox.js').queue(root, { to: B, from: DM, message, at: iso(NOW - H) });
  if (sentBack || review) {
    const R = require('../lib/reviews.js');
    const head = 'a'.repeat(40);
    const add = (row) => R.append(root, '7', { head, at: iso(NOW - H), ...row }, DM);
    add({ type: 'request', beads: ['ex-1'], reviewer: 'pr-reviewer-7', title: 'A change', owner: B, authors: [B] });
    if (sentBack) { add({ type: 'review', result: 'changes', reviewer: 'pr-reviewer-7', kind: 'independent', summary: 'a finding' }); add({ type: 'sent-back', reason: 'changes' }); }
    if (review === 'passed') add({ type: 'review', result: 'pass', reviewer: 'pr-reviewer-7', kind: 'independent', summary: 'ok' });
  }
  if (handoff) require('../lib/handoff.js').queue(root, { bead: 'ex-9', step: 'deploy', to: DM, from: DM, pr: '9', sha: 'b'.repeat(40), at: iso(NOW - H) });
  if (started) fs.mkdirSync(path.join(root, WD.REL), { recursive: true });
  if (started) fs.writeFileSync(path.join(root, WD.REL, 'revive.ndjson'), `${JSON.stringify({ type: 'start', instance: B, at: iso(NOW - H / 2) })}\n`);
  return root;
}

const bead = (state, extra = {}) => ({
  id: 'ex-1', title: 'A story', status: ['ready', 'assigned'].includes(state) ? 'open' : 'in_progress', priority: state === 'ready' ? 0 : 2,
  assignee: state === 'ready' ? '' : `dev@pc/${B}`, labels: ['story', ...(['merged', 'deployed'].includes(state) ? [`state-${state}`] : [])],
  created_at: iso(NOW - 9 * H), updated_at: iso(NOW - 5 * H), notes: '', ...extra,
});
const STATES = ['ready', 'assigned', 'in progress', 'under review', 'merged', 'deployed'];

// the dry run on a project: { out, keys (of the blocker reports due) }. carried: the manager has already been
// woken once for the review record, so that one more wake for it would be a repeat
function dryRun(root, beads, now = NOW, { carried = false } = {}) {
  const store = { list: () => beads, ready: () => beads.filter((b) => b.status === 'open'), show: (id) => beads.find((b) => b.id === id) || null };
  const read = () => WD.read(root, { bd: store, now: iso(now), installed: true });
  let res = read();
  if (res.unreadable) throw new Error(res.unreadable);
  const seen = carried ? res.stalls.filter((s) => s.kind === 'manager').map((s) => s.key) : [];
  if (seen.length) { WD.log(root, { type: 'wake', instance: DM, pid: 1, at: iso(now - 2 * H), keys: seen }); res = read(); }
  const out = wake(root, res, { now: iso(now), dryRun: true, live: [], home: TMP, env: {}, versionProblem: () => null }).join('\n');
  return { out, keys: res.stalls.filter((s) => String(s.key).startsWith('blocked:')).map((s) => s.key) };
}
const inState = (state, extra, options = {}) => dryRun(project({ review: state === 'under review' ? 'waiting' : null, ...options }), [bead(state, extra)], NOW, { carried: state === 'under review' });

// the role pass (watchdog.js pass) on the same kind of project, in-process: what it would do, as JSON
function rolePass(beads, ready = []) {
  const root = project();
  const res = RW.read(root, { bd: { list: () => beads, ready: () => ready, show: () => null }, now: iso(NOW), live: null });
  if (res.unreadable) throw new Error(res.unreadable);
  const done = RW.pass(res);
  return { out: JSON.stringify({ own: done.own.map((x) => x.line), actions: done.instances.filter((x) => x.action).map((x) => ({ instance: x.instance, ...x.action })), team: done.team }) };
}

const WORK = /is assigned to you and waiting|You hold nothing and|Nothing is in progress although|unclaimed\. Assign it|ex-1 has not moved for|ex-1 is (?:merged|deployed) and has not moved|'s PR \S+ has waited|PR \d+ \(ex-1\)[^"]*Take it now/;
const REPORT = /has a blocker noted/g;
const reports = (out) => (out.match(REPORT) || []).length;
const note = (text = 'waits on a sign-in.', t = NOW - 3 * H) => `${iso(t)} ${B}: Blocked: ${text}`;

const results = {};
function show(n, name, run, ok) {
  console.log(`== c${n}: ${name}`);
  console.log(run.out);
  const good = Boolean(ok(run.out));
  if (!good) console.log(`-- c${n} not met in this case`);
  results[n] = (results[n] !== false) && good;
  return run;
}

console.log('This demo runs the watchdog read and dry-run wake in-process, not through the watchdog.js command line.');
try {
  for (const state of STATES) {
    show(1, `${state}, no blocker (control)`, inState(state), (o) => WORK.test(o));
    for (const [form, notes] of [['dated', note()], ['undated', 'Blocked: waits on a sign-in.'], ['undated after a dated note', `2026-11-07 ${B}: claimed.\nBlocked: waits on a sign-in.`]]) {
      show(1, `${state}, ${form}`, inState(state, { notes }), (o) => !WORK.test(o));
    }
    show(1, `${state}, "no longer blocked" in prose`, inState(state, { notes: `2026-11-07 ${B}: no longer blocked; building.` }), (o) => WORK.test(o));
  }

  const acts = (o) => /"kind":"(?:restart|reassign|raise|unblock|note-block|add-builder)"/.test(o);
  show(2, 'role pass, work in progress with no blocker (control)', rolePass([bead('in progress')]), acts);
  show(2, 'role pass, blocked work in progress', rolePass([bead('in progress', { notes: note() })]), (o) => !acts(o));

  const story = (id, extra = {}) => bead('ready', { id, priority: 2, ...extra });
  const held = () => story('ex-1', { notes: 'Blocked: waits on a sign-in.' });
  show(2, 'ready stories, one blocked and one named by an owner step', dryRun(project({ steps: ['ex-2'] }), [held(), story('ex-2')]), (o) => !WORK.test(o));
  show(2, 'builder holds only a blocked unstarted bead; another story is ready', dryRun(project(), [held0(), story('ex-3')]), (o) => /You hold nothing and ex-3 is ready/.test(o) && !/ex-1 is assigned/.test(o));

  for (const state of ['merged', 'deployed', 'under review']) show(3, `${state}, no blocker`, inState(state), (o) => (state === 'under review' ? /'s PR 7 has waited/ : new RegExp(`ex-1 is ${state} and has not moved`)).test(o));

  const blocked = (notes) => bead('in progress', { notes, updated_at: iso(NOW - 3 * H) });
  const woken = (root, run, now) => { if (run.keys.length) WD.log(root, { type: 'wake', instance: DM, pid: 1, at: iso(now), keys: run.keys }); };
  {
    const root = project();
    show(4, 'noted an hour ago: not yet', dryRun(root, [blocked(note(undefined, NOW - H))]), (o) => reports(o) === 0);
    const first = show(4, 'past the quiet time', dryRun(root, [blocked(note())]), (o) => reports(o) === 1);
    woken(root, first, NOW);
    const passed = `${note()}\n${iso(NOW + H)} ${DM} pass: ${B} fails (quiet); action note-block`;
    show(4, '2 h later, after a pass note', dryRun(root, [blocked(passed)], NOW + 2 * H), (o) => reports(o) === 0);
    show(4, '12 h later, the same text appended again', dryRun(root, [blocked(`${passed}\n${note(undefined, NOW + 9 * H)}`)], NOW + 12 * H), (o) => reports(o) === 0);
    const next = show(4, '25 h later', dryRun(root, [blocked(passed)], NOW + 25 * H), (o) => reports(o) === 1);
    woken(root, next, NOW + 25 * H);
    show(4, '27 h later', dryRun(root, [blocked(passed)], NOW + 27 * H), (o) => reports(o) === 0);
  }
  {
    const root = project();
    woken(root, dryRun(root, [blocked(note())]), NOW);
    const changed = [blocked(`${note()}\n${note('waits on a payment.', NOW - 2.5 * H)}`)];
    show(5, 'changed text, 30 min after the last wake', dryRun(root, changed, NOW + H / 2), (o) => reports(o) === 0 && /one wake an hour/.test(o));
    show(5, 'changed text, 2 h after the last wake', dryRun(root, changed, NOW + 2 * H), (o) => reports(o) === 1 && /waits on a payment/.test(o));
  }

  const queue = /owner's queue/;
  show(6, 'the blocker names the owner', inState('in progress', { notes: note('the owner must sign in.') }), (o) => reports(o) === 1 && queue.test(o));
  show(6, 'an owner step names the bead', inState('in progress', { notes: note() }, { steps: ['ex-1'] }), (o) => reports(o) === 1 && queue.test(o));
  show(6, 'neither', inState('in progress', { notes: note() }), (o) => reports(o) === 1 && !queue.test(o));
  for (const state of STATES) show(6, `${state}, owner step with no blocker note`, inState(state, {}, { steps: ['ex-1'] }), (o) => !WORK.test(o) && reports(o) === 0);

  for (const state of ['assigned', 'in progress', 'merged']) {
    const dated = `2026-11-07 ${B}: Blocked: waits on a sign-in.`;
    show(7, `${state}, a later dated note`, inState(state, { notes: `${dated}\n2026-11-07 ${B}: the sign-in is done.` }), (o) => WORK.test(o));
    show(7, `${state}, a later "Unblocked:" line`, inState(state, { notes: `${dated}\nUnblocked: signed in.` }), (o) => WORK.test(o));
    show(7, `${state}, a later dated "Unblocked:" line`, inState(state, { notes: `${dated}\n2026-11-07 ${DM}: Unblocked: signed in.` }), (o) => WORK.test(o));
    show(7, `${state}, the owner step closed (none open)`, inState(state), (o) => WORK.test(o));
    show(7, `${state}, an ordinary undated line`, inState(state, { notes: `${dated}\nstill nothing.` }), (o) => !WORK.test(o));
  }

  const dated = note();
  show(8, 'message on blocked work', inState('in progress', { notes: dated }, { messages: ['merge main into your branch'] }), (o) => /merge main into your branch/.test(o));
  show(8, 'send-back on blocked work', inState('in progress', { notes: dated }, { sentBack: true }), (o) => /PR 7 was sent back to you/.test(o));
  const merged = bead('merged', { id: 'ex-9' });
  show(8, 'handoff beside blocked work', dryRun(project({ handoff: true }), [bead('in progress', { notes: dated }), merged]), (o) => /PR 9 is merged \(ex-9\)/.test(o));
  show(8, 'new work for the builder that holds a blocked bead', dryRun(project(), [held0(), story('ex-3')]), (o) => /You hold nothing and ex-3 is ready/.test(o));
  show(8, 'first start on blocked work', inState('in progress', { notes: dated }, { started: true }), (o) => /started by the team revive/.test(o));
  show(8, 'a passing review waits for the manager (first wake)', inState('in progress', { notes: dated }, { review: 'passed' }), (o) => /PR 7 \(ex-1\) has a passing review/.test(o));
  show(8, 'the same passing review again, the bead still blocked: not sent', dryRun(project({ review: 'passed' }), [bead('in progress', { notes: dated })], NOW, { carried: true }), (o) => !/has a passing review/.test(o) && reports(o) === 1);
  show(8, 'the same passing review again, no blocker (control)', dryRun(project({ review: 'passed' }), [bead('in progress')], NOW, { carried: true }), (o) => /has a passing review/.test(o));
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}

// an assigned, not yet started bead written as blocked
function held0() { return bead('assigned', { notes: 'Blocked: waits on a sign-in.' }); }

for (let n = 1; n <= 8; n += 1) console.log(`c${n} result: ${results[n] === true ? 'ok' : 'FAIL'}`);
process.exitCode = Object.keys(results).length === 8 && Object.values(results).every(Boolean) ? 0 : 1;

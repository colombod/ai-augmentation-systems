// scripts/daily-plan-progress.test.js — the owner asked for progress and read the briefing as "issues
// and blocked work" (dec-chief-of-staff-000221): it printed stalls, a blocked story and "10 decisions",
// 8 of them stale, and one count line about what shipped. The briefing now leads with what shipped,
// one line per change marked merged, live or checked from the record, then the open problems, and it
// counts only the questions still waiting on the owner.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const DP = require('./lib/daily-plan.js');
const G = require('./lib/gates.js');
const R = require('./lib/operator-records.js');
const log = require('./lib/operator-log.js');
const { makeProject, memBd, shipped } = require('./testing/gate-fixture.js');
const plan = require('./plan.js');

const COS = 'chief-of-staff';
const meta = (story) => ({ roadmap_ref: 'vault/roadmap.md@abc1234 phase 1', surface: 'S1', area: 'collection', story, story_file: `${story}.md` });
const storyOf = (id, title, labels = []) => ({ id: `ex-${id}`, title, status: 'open', parent: 'ex-vault-ph1', labels: ['roadmap', 'phase-1', 'story', 'wave-1', ...labels], metadata: meta(id) });
const fixOf = (id, title, labels = [], status = 'open') => ({ id: `ex-${id}`, title, status, labels: ['bug', ...labels], metadata: {} });
const teamOf = (root) => JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'team', 'team.json'), 'utf8'));
const deps = (root, beads, extra = {}) => ({ who: { root, team: teamOf(root), roleId: COS, instance: COS }, bd: memBd(beads), budget: { set: false }, ci: { red: false }, ...extra });

// yesterday's plan with every bead open, then today's states on the beads
async function sinceYesterday(root, beads, raise) {
  const d = deps(root, beads);
  assert.equal((await plan.main(['today'], { ...d, now: '2026-10-18T08:00:00Z' })).code, 0);
  for (const [id, states] of Object.entries(raise)) shipped(d.bd.beads.get(id), ...states);
  return d;
}

test('2ys (1, 2): what shipped since yesterday leads, one plain line per change marked from the record, then the open problems', async () => {
  const root = makeProject();
  const beads = [storyOf('vault-0n9-3', 'Build vault-0n9-3: Import a collection'), storyOf('vault-0n9-4', 'Build vault-0n9-4: Show the collection summary'),
    storyOf('vault-0n9-5', 'Build vault-0n9-5: Search the collection'), fixOf('bug-1', '[bug] A handoff waits for the next watchdog pass')];
  const d = await sinceYesterday(root, beads, { 'ex-vault-0n9-3': ['merged'], 'ex-vault-0n9-4': ['merged', 'deployed'], 'ex-bug-1': ['merged'] });
  // an open problem: a step only the owner can take
  require('./lib/owner-queue.js').add(root, { kind: 'signin', what: 'Sign in to the provider', where: 'the browser', steps: 'open the page and sign in' }, { instance: COS });
  const b = await plan.main(['brief'], { ...d, now: '2026-10-19T08:00:00Z' });
  assert.equal(b.code, 0, b.out);
  const lines = b.out.split('\n');
  assert.deepEqual(lines.slice(0, 4), [
    "Since yesterday: 3 changes merged, 1 live, 0 checked on the customer's app.",
    'Show the collection summary: live.',
    'Import a collection by dropping a CSV in the chat: merged.',
    'A handoff waits for the next watchdog pass: merged.',
  ]);
  // the open problems follow what shipped, never before it
  const wait = lines.findIndex((l) => l === 'Waiting on you: 1 step only you can take, in one list.');
  assert.ok(wait > 3, b.out);
  assert.deepEqual(lines.filter((l) => /Search the collection/.test(l)).map((l) => l.slice(0, 24)), ['Today the team works on: '.slice(0, 24)], 'a story that did not move is not news, and what shipped is not today\'s work');
  assert.equal(lines[lines.length - 1], 'Ask for details on any item');
  // the plan row records the fix's state, so tomorrow's briefing reads it back
  const row = await plan.main(['today'], { ...d, now: '2026-10-19T09:00:00Z' });
  assert.equal(row.code, 0, row.out);
  const rec = DP.latest(root, '2026-10-19');
  assert.equal(rec.states['ex-bug-1'], 'merged');
  assert.deepEqual(rec.tracks, ['story', 'fix', 'record']);
  const next = await plan.main(['brief'], { ...d, now: '2026-10-20T08:00:00Z' });
  assert.match(next.out, /^Since yesterday: nothing new merged, live or checked on the customer's app\.$/m);
});

test('2ys (1): a story checked only by the done gate\'s rule; past four changes the rest is counted, and the shortest briefing is the shipped line', async () => {
  const root = makeProject();
  const beads = Array.from({ length: 6 }, (_, i) => storyOf(`vault-s${i}`, `Build vault-s${i}: Story number ${i}`));
  // state-verified with no evidence rows: the record does not say checked, so the line says live
  const raise = Object.fromEntries(beads.map((b, i) => [b.id, i === 0 ? ['merged', 'deployed', 'verified'] : ['merged']]));
  const d = await sinceYesterday(root, beads, raise);
  const lines = (await plan.main(['brief'], { ...d, now: '2026-10-19T08:00:00Z' })).out.split('\n');
  assert.equal(lines[0], "Since yesterday: 6 changes merged, 1 live, 0 checked on the customer's app.");
  assert.equal(lines[1], 'Story number 0: live.');
  assert.equal(lines.filter((l) => /^Story number \d: merged\.$/.test(l)).length, 3);
  assert.equal(lines[5], 'And 2 more changes.');
  const one = DP.brief(DP.facts(root, { bd: d.bd, team: teamOf(root), budget: { set: false }, now: '2026-10-19T08:00:00Z' }), { prev: DP.previous(root, '2026-10-19'), limit: 1 });
  assert.deepEqual(one, ["Since yesterday: 6 changes merged, 1 live, 0 checked on the customer's app. Ask for details on any item"]);
});

test('the plan and the briefing use the plain name the Product Manager wrote, and call no item without a story one of a wave', async () => {
  const root = makeProject();
  const named = (b, name) => ({ ...b, metadata: { ...b.metadata, answers: { draws_on: 'nothing: it broke', leaves_behind: 'one-off: a team that goes on', reaches: 'the status page', name } } });
  const beads = [named(storyOf('vault-0n9-3', 'Build vault-0n9-3: Import'), 'Bringing your cards in'), named(fixOf('bug-1', '[bug] gate.js race'), 'Two saves at once'), named({ ...fixOf('t-1', 'Tidy watch.js'), labels: [] }, 'A calmer status page')];
  const d = await sinceYesterday(root, beads, { 'ex-vault-0n9-3': ['merged'], 'ex-bug-1': ['merged'] });
  const today = (await plan.main(['today'], { ...d, now: '2026-10-19T07:00:00Z' })).out;
  assert.match(today, /\n4\. Next work:\n[^\n]*ex-t-1/);
  assert.doesNotMatch(today, /current wave/);
  const brief = (await plan.main(['brief'], { ...d, now: '2026-10-19T08:00:00Z' })).out;
  for (const re of [/^Bringing your cards in: merged\.$/m, /^Two saves at once: merged\.$/m, /^Today the team works on: A calmer status page\.$/m]) assert.match(brief, re);
});

test('2ys (1): against a plan row from before fixes were tracked, no old fix is reported as shipped since then', async () => {
  const root = makeProject();
  const beads = [storyOf('vault-0n9-4', 'Build vault-0n9-4: Show the collection summary'), shipped(fixOf('bug-old', '[bug] Merged weeks ago', [], 'closed'), 'merged', 'deployed')];
  // yesterday's row as an earlier release wrote it: story states only, no tracks
  fs.mkdirSync(path.join(root, DP.REL), { recursive: true });
  fs.writeFileSync(path.join(root, DP.REL, '2026-10-18.ndjson'), `${JSON.stringify({ seq: 1, type: 'plan', at: '2026-10-18T08:00:00Z', by: COS, items: [], states: { 'ex-vault-0n9-4': 'open' } })}\n`);
  const d = deps(root, beads);
  const b = await plan.main(['brief'], { ...d, now: '2026-10-19T08:00:00Z' });
  assert.match(b.out, /^Since yesterday: nothing new merged, live or checked on the customer's app\.$/m);
  assert.ok(!/Merged weeks ago/.test(b.out), b.out);
  // with no plan at all, so far counts every fix on the record
  const fresh = makeProject();
  assert.match((await plan.main(['brief'], deps(fresh, beads))).out, /^Merged weeks ago: live\.$/m);
});

// the operator records as the Chief of Staff writes them: one input, one decision answering a question,
// a withdrawn question, a question about finished work and one still waiting
function records(root) {
  const SID = 'sess-cos';
  // the owner's reply comes after the question it answers
  const said = new Date(Date.now() + 60e3).toISOString();
  const tr = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'brief-tr-')), 't.jsonl');
  fs.writeFileSync(tr, `${JSON.stringify({ type: 'user', origin: { kind: 'human' }, promptSource: 'typed', promptId: 'p0', uuid: 'u0', timestamp: said, sessionId: SID, message: { role: 'user', content: 'Use Postgres for the orders service.' } })}\n`);
  const by = { instance: COS, role: COS, session_id: SID, host: 'pc', machine: R.machineId() };
  const scope = (beads) => ({ beads, labels: [], initiatives: [] });
  const ask = (text, beads) => R.recordQuestion({ projectRoot: root, text, asker: { instance: COS, role: COS, bead: null }, scope: scope(beads), by });
  const answered = ask('Which database do orders use?', ['ex-1']);
  log.syncTranscript({ projectRoot: root, transcriptPath: tr, sessionId: SID, instance: COS, role: COS, host: 'pc' });
  const input = log.listInputs(root, { source: 'human' })[0].id;
  R.recordDecision({ projectRoot: root, cite: input, quote: 'use postgres for the orders service', statement: 'Orders use Postgres', scope: scope(['ex-1']), answers: [answered.id], by });
  const withdrawn = ask('Retire the old queue?', ['ex-1']);
  R.withdraw({ projectRoot: root, question: withdrawn.id, reason: 'the builder found it in the docs', by });
  ask('Open the old import area again?', ['ex-done']);
  return { live: ask('Open feature-map as a new product area?', ['ex-1']) };
}

test('2ys (3): withdrawn, answered and stale questions are not counted as waiting on the owner', async () => {
  const root = makeProject();
  const { live } = records(root);
  const beads = [storyOf('vault-0n9-4', 'Build vault-0n9-4: Show the collection summary'), { id: 'ex-1', title: 'Orders', status: 'open', labels: [], metadata: {} },
    { id: 'ex-done', title: 'Old import', status: 'closed', labels: [], metadata: {} }];
  const d = deps(root, beads);
  // the records hold four questions; one is still the owner's
  assert.equal(R.ledger(root, {}).length, 4);
  const f = DP.facts(root, { bd: d.bd, team: teamOf(root), budget: { set: false } });
  assert.deepEqual(f.questions.map((q) => q.id), [live.id]);
  assert.match((await plan.main(['brief'], d)).out, /^Waiting on you: 1 decision for you\.$/m);
  // once its work closes, that question is stale too
  d.bd.beads.get('ex-1').status = 'closed';
  assert.match((await plan.main(['brief'], d)).out, /^Nothing is waiting on you\.$/m);
});

test('2ys (1, 2): on a busy day what shipped gives way to a count, so the line on what waits on the owner stays in the briefing', async () => {
  const root = makeProject();
  const beads = Array.from({ length: 6 }, (_, i) => storyOf(`vault-s${i}`, `Build vault-s${i}: Story number ${i}`));
  const d = await sinceYesterday(root, beads, Object.fromEntries(beads.map((b) => [b.id, ['merged']])));
  require('./lib/owner-queue.js').add(root, { kind: 'signin', what: 'Sign in to the provider', where: 'the browser', steps: 'open the page and sign in' }, { instance: COS });
  // no host's places: these count the briefing's lines, which must not hang on the machine running them
  const f = DP.facts(root, { bd: d.bd, team: teamOf(root), budget: { set: false }, now: '2026-10-19T08:00:00Z', places: [] });
  const lines = DP.brief(f, { prev: DP.previous(root, '2026-10-19'), limit: 5 });
  assert.deepEqual(lines, [
    "Since yesterday: 6 changes merged, 0 live, 0 checked on the customer's app.",
    'Story number 0: merged.',
    'And 5 more changes.',
    'Waiting on you: 1 step only you can take, in one list.',
    'Ask for details on any item',
  ]);
});

test('2ys (1, 2): with room for one change line and several changes, the count line stands alone, so the line on what waits on the owner stays', async () => {
  const root = makeProject();
  const beads = Array.from({ length: 7 }, (_, i) => storyOf(`vault-s${i}`, `Build vault-s${i}: Story number ${i}`));
  const d = await sinceYesterday(root, beads, Object.fromEntries(beads.slice(0, 6).map((b) => [b.id, ['merged']])));
  require('./lib/owner-queue.js').add(root, { kind: 'signin', what: 'Sign in to the provider', where: 'the browser', steps: 'open the page and sign in' }, { instance: COS });
  // no host's places: these count the briefing's lines, which must not hang on the machine running them
  const f = DP.facts(root, { bd: d.bd, team: teamOf(root), budget: { set: false }, now: '2026-10-19T08:00:00Z', places: [] });
  const lines = DP.brief(f, { prev: DP.previous(root, '2026-10-19'), limit: 4 });
  assert.deepEqual(lines, [
    "Since yesterday: 6 changes merged, 0 live, 0 checked on the customer's app.",
    'Waiting on you: 1 step only you can take, in one list.',
    'Today the team works on: Build vault-s6: Story number 6.',
    'Ask for details on any item',
  ]);
});

test('T1: plan.js brief carries building.js\'s headline: what is really running now, so the reply never adds a claim of its own', async () => {
  const root = makeProject();
  const d = deps(root, [storyOf('vault-0n9-3', 'Build vault-0n9-3: Import a collection')]);
  const inProgress = [{ id: 'ex-import-1', title: 'Import a collection', status: 'in_progress', assignee: 'dev@pc/builder-1' }];
  const run = (building, extra = {}) => plan.main(['brief'], { ...d, now: '2026-10-19T08:00:00Z', building, ...extra });
  // work marked in progress and no builder session: said, never "builder-1 is building it"
  const none = await run({ live: [], bd: () => ({ list: () => inProgress }), roster: () => ({}) });
  assert.equal(none.code, 0, none.out);
  const lines = none.out.split('\n');
  assert.match(lines[1], /^Nothing is being built right now: 1 piece of work is marked in progress but no builder session is running\.$/);
  assert.match(lines[0], /^So far|^Since/, 'what shipped still leads');
  assert.equal(lines[lines.length - 1], 'Ask for details on any item');
  assert.doesNotMatch(none.out, /is being built by|builder-1/);
  // a busy session of the holder: working
  const busy = await run({ live: [{ cwd: path.join(root, '..', 'ex-team', 'builder-1'), name: 'x', status: 'busy', pid: 5, sessionId: 's' }], bd: () => ({ list: () => inProgress }), roster: () => ({ 'builder-1': { role_dir: path.join(root, '..', 'ex-team', 'builder-1') } }) });
  assert.match(busy.out.split('\n')[1], /has a session working on it now/);
  // a read that fails is said in the brief, not skipped
  const unreadable = await run({ live: null, bd: () => ({ list: () => inProgress }), roster: () => ({}) });
  assert.match(unreadable.out.split('\n')[1], /^Not known what is being built: could not read the open sessions/);
  const boom = await run({ live: [], bd: () => ({ list: () => { throw new Error('bd is down'); } }), roster: () => ({}) });
  assert.match(boom.out.split('\n')[1], /^Not known what is being built: could not read the in-progress beads/);
  // the brief keeps its limit: the headline takes one of the lines
  const short = await plan.main(['brief', '--limit', '4'], { ...d, now: '2026-10-19T08:00:00Z', building: { live: [], bd: () => ({ list: () => [] }), roster: () => ({}) } });
  assert.ok(short.out.split('\n').length <= 4, short.out);
  assert.match(short.out, /Nothing is being built right now: no work is marked in progress/);
});

// Third review, M3: the line read the caller's own project only, so "Nothing is being built right now" was said
// while a builder of a product the Chief of Staff serves was working.
test('M3: the line on what is running covers the products the Chief of Staff serves and names them; products that could not be listed are said', async () => {
  const fs = require('fs');
  const root = makeProject();
  const served = makeProject();
  const tf = path.join(served, '.delivery', 'team', 'team.json');
  fs.writeFileSync(tf, JSON.stringify({ ...JSON.parse(fs.readFileSync(tf, 'utf8')), project: 'garden' }));
  const d = deps(root, [storyOf('vault-0n9-3', 'Build vault-0n9-3: Import a collection')]);
  const inProgress = [{ id: 'gd-import-1', title: 'Import a collection', status: 'in_progress', assignee: 'dev@pc/builder-1' }];
  const dir = path.join(served, '..', 'garden-team', 'builder-1');
  const busy = [{ cwd: dir, name: 'x', status: 'busy', pid: 5, sessionId: 's' }];
  // the served product's beads through its own store; the caller's own project has nothing in progress
  const building = (more) => ({ live: busy, bd: (r) => ({ list: () => (path.resolve(r) === path.resolve(served) ? inProgress : []) }), roster: (r) => (path.resolve(r) === path.resolve(served) ? { 'builder-1': { role_dir: dir } } : {}), pause: () => ({ paused: false }), ...more });
  const line = async (b) => (await plan.main(['brief'], { ...d, now: '2026-10-19T08:00:00Z', building: b })).out.split('\n')[1];
  // the caller's own project alone, as before the fix: nothing, which was false for what the Chief of Staff answers for
  assert.equal(await line(building({})), 'Nothing is being built right now: no work is marked in progress.');
  // the products found on the host's list by their committed served_by (lib/team-versions.js productRoots)
  const gitShow = (r) => JSON.stringify({ roles: [{ id: 'chief-of-staff', ...(path.resolve(r) === path.resolve(served) ? { retired: true, served_by: root } : {}) }] });
  assert.equal(await line(building({ rootDeps: { roots: [root, served], gitShow } })), '1 of 1 piece of work in progress has a session working on it now. That covers example and the product it serves (garden).');
  assert.equal(await line(building({ roots: [root, served], live: [] })), 'Nothing is being built right now: 1 piece of work is marked in progress but no builder session is running. That covers example and the product it serves (garden).');
  // a product on the list that this project does not serve is not read
  const notServed = (r) => JSON.stringify({ roles: [{ id: 'chief-of-staff' }] });
  assert.equal(await line(building({ rootDeps: { roots: [root, served], gitShow: notServed } })), 'Nothing is being built right now: no work is marked in progress.');
  // the host's list cannot be read: the line names the one project it read, and why
  const cfg = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cfg-'));
  fs.mkdirSync(path.join(cfg, 'delivery'), { recursive: true });
  const HM = require('./lib/host-manager.js');
  fs.mkdirSync(path.dirname(HM.hostFile({ XDG_CONFIG_HOME: cfg }, cfg)), { recursive: true });
  fs.writeFileSync(HM.hostFile({ XDG_CONFIG_HOME: cfg }, cfg), '{ not json');
  const unread = (await plan.main(['brief'], { ...d, env: { ...d.env, XDG_CONFIG_HOME: cfg }, now: '2026-10-19T08:00:00Z', building: building({ rootDeps: { home: cfg } }) })).out.split('\n')[1];
  assert.match(unread, /^Nothing is being built right now: no work is marked in progress\. That covers example only: the products it serves could not be listed \(the host's team list could not be read \(.*\), so the products it names were not looked for\)\.$/);
});

// Third review, L3: `--limit 1` printed two lines. The limit is the number of lines printed, the line on what is
// running included.
test('L3: plan.js brief --limit <n> prints at most n lines: one is the outcome with the offer, two add what is running, three and more the rest', async () => {
  const root = makeProject();
  const d = deps(root, [storyOf('vault-0n9-3', 'Build vault-0n9-3: Import a collection')]);
  const building = { live: [], bd: () => ({ list: () => [] }), roster: () => ({}) };
  const brief = async (n) => (await plan.main(['brief', '--limit', String(n)], { ...d, now: '2026-10-19T08:00:00Z', building })).out.split('\n');
  const RUN = 'Nothing is being built right now: no work is marked in progress.';
  assert.deepEqual(await brief(1), ["So far: nothing new merged, live or checked on the customer's app. Ask for details on any item"]);
  assert.deepEqual(await brief(2), ["So far: nothing new merged, live or checked on the customer's app.", `${RUN} Ask for details on any item`]);
  const three = await brief(3);
  assert.deepEqual([three.length, three[0], three[1], three[2]], [3, "So far: nothing new merged, live or checked on the customer's app.", RUN, 'Ask for details on any item']);
  for (const n of [4, 5, 8, 12]) {
    const lines = await brief(n);
    assert.ok(lines.length <= n, `--limit ${n} printed ${lines.length} lines`);
    assert.equal(lines[1], RUN);
    assert.equal(lines[lines.length - 1], 'Ask for details on any item');
  }
});

test('459t.48: a briefing names a step held for a yes, with how long it is open', () => {
  const root = makeProject();
  require('fs').mkdirSync(require('path').join(root, '.delivery', 'owner-queue'), { recursive: true });
  require('fs').writeFileSync(require('path').join(root, '.delivery', 'owner-queue', 'chief-of-staff.ndjson'),
    `${JSON.stringify({ type: 'step', id: 'o-1', kind: 'consent', what: 'Put the search page live', refusal: 'refused', role: 'builder-1', at: '2026-10-19T05:00:00Z' })}\n`);
  const f = DP.facts(root, { bd: deps(root, []).bd, team: teamOf(root), budget: { set: false }, now: '2026-10-19T08:00:00Z', places: [] });
  assert.ok(DP.brief(f, {}).includes('Waiting on you: 1 step only you can take, in one list; your yes for: Put the search page live, in the chat "builder-1@ex" in the Claude app, no link to it is known now (open 3 h).'));
});

test('459t.71: a briefing with more than two steps held for a yes gives the link of each chat the rest wait in, once', () => {
  const root = makeProject();
  const f = DP.facts(root, { bd: deps(root, []).bd, team: teamOf(root), budget: { set: false }, now: '2026-10-19T08:00:00Z', places: [] });
  const link = (n) => `[builder-${n}@ex](https://claude.ai/code/session_EXAMPLE${n})`;
  const step = (n, more = {}) => ({ product: 'garden', what: `Step ${n}`, at: '2026-10-19T05:00:00Z', chat: link(n), ...more });
  const waits = (held) => DP.brief({ ...f, served: { held, unread: [] } }, {}).find((l) => l.startsWith('Waiting on you'));
  const two = `Waiting on you: your yes for: garden: Step 1, in ${link(1)} (open 3 h); your yes for: garden: Step 2, in ${link(2)} (open 3 h)`;
  assert.equal(waits([step(1), step(2)]), `${two}.`);
  assert.equal(waits([step(1), step(2), step(3)]), `${two}; 1 more held for your yes, in ${link(3)}.`);
  assert.equal(waits([step(1), step(2), step(3), step(3), step(4)]), `${two}; 3 more held for your yes, in ${link(3)} and ${link(4)}.`);
  // a chat that cannot be read now: where the step was stored to wait
  assert.equal(waits([step(1), step(2), step(3, { chat: undefined, where: 'the chat "builder-3@ex" in the Claude app' })]), `${two}; 1 more held for your yes, in the chat "builder-3@ex" in the Claude app.`);
});

test('459t.48: a briefing names a step a served product holds, with its product, and says when its queue cannot be read', async () => {
  const fs = require('fs');
  const root = makeProject();
  const served = makeProject();
  const tf = path.join(served, '.delivery', 'team', 'team.json');
  fs.writeFileSync(tf, JSON.stringify({ ...JSON.parse(fs.readFileSync(tf, 'utf8')), project: 'garden' }));
  const d = deps(root, []);
  const dir = path.join(served, '.delivery', 'owner-queue');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'chief-of-staff.ndjson'), `${JSON.stringify({ type: 'step', id: 'o-1', kind: 'consent', what: 'Put the search page live', refusal: 'refused', role: 'builder-1', at: '2026-10-19T05:00:00Z' })}\n`);
  const brief = async () => (await plan.main(['brief'], { ...d, now: '2026-10-19T08:00:00Z', building: { roots: [root, served], live: [], bd: () => ({ list: () => [] }), roster: () => ({}) } })).out;
  assert.match(await brief(), /^Waiting on you: your yes for: garden: Put the search page live, in the chat "builder-1@ex" in the Claude app, no link to it is known now \(open 3 h\)\.$/m);
  fs.rmSync(dir, { recursive: true });
  assert.match(await brief(), /^Nothing is waiting on you\.$/m);
  fs.writeFileSync(dir, 'not a folder');
  assert.match(await brief(), /^Nothing is waiting on you here; whether garden holds a step for you could not be read\.$/m);
});

// ---------- what is new on the page of what the product does ----------

const PHEAD = ['| Area | Feature | State | Since | Proof | Note | PRD |', '|---|---|---|---|---|---|---|'];
// rows: [feature, state, items, since?]; a row whose state is 'planned' stands in the second table
function writePage(root, rows) {
  const line = ([feature, state, items, since = '2026-10-18']) => `| shelf | ${feature} | ${state} | ${since} | x |  | F1 | <!-- items: ${items} -->`;
  const next = rows.filter((r) => r[1] === 'planned').map(([feature, , items]) => `| shelf | ${feature} | next | F1 | <!-- items: ${items} -->`);
  fs.writeFileSync(path.join(root, '.delivery', 'product-map.md'), ['# Shop', '', ...PHEAD, ...rows.filter((r) => r[1] !== 'planned').map(line), '', '## Planned', '', '| Area | Feature | Where it stands | PRD |', '|---|---|---|---|', ...next, ''].join('\n'));
}
const STATES = { merged: ['merged'], live: ['merged', 'deployed'], checked: ['merged', 'deployed', 'verified'] };
function shop(n = 8) {
  const root = makeProject();
  const d = deps(root, Array.from({ length: n }, (_, i) => storyOf(`i${i}`, `Build i${i}: Work ${i}`)));
  const mark = (id, state) => { const b = d.bd.beads.get(`ex-${id}`); b.labels = b.labels.filter((l) => !l.startsWith('state-')); if (state) shipped(b, ...STATES[state]); };
  const day = async (date, cmd, ...argv) => { const r = await plan.main([cmd, ...argv], { ...d, now: `2026-10-${date}T08:00:00Z` }); assert.equal(r.code, 0, r.out); return r.out; };
  const brief = async (date) => (await day(date, 'brief')).split('\n').filter((l) => /^(New in your product|Built, waits to be installed|To be checked again):/.test(l));
  return { root, d, mark, day, brief };
}

test('briefing: what is new in the product, in the page\'s words and once', async () => {
  const s = shop();
  writePage(s.root, [['Lend a title', 'planned', 'ex-i0'], ['Find a title', 'planned', 'ex-i1, ex-i2']]);
  await s.day('18', 'today');
  // from nothing to merged: it waits; the item it names gets no line of its own
  s.mark('i0', 'merged'); s.mark('i3', 'merged');
  writePage(s.root, [['Lend a title.', 'merged', 'ex-i0', '2026-10-01'], ['Find a title', 'planned', 'ex-i1, ex-i2']]);
  const first = await s.day('19', 'brief');
  assert.match(first, /^Built, waits to be installed: Lend a title\.$/m);
  assert.doesNotMatch(first, /^Work 0:/m);
  assert.match(first, /^Work 3: merged\.$/m);
  assert.match(first, /^Since yesterday: 2 changes merged/);
  await s.day('19', 'today');
  // merged to live: new, once
  s.mark('i0', 'live');
  writePage(s.root, [['Lend a title', 'live', 'ex-i0'], ['Find a title', 'planned', 'ex-i1, ex-i2']]);
  assert.deepEqual(await s.brief('20'), ['New in your product: Lend a title.']);
  await s.day('20', 'today');
  // live to checked: no line of the page, the item's own stays
  s.mark('i0', 'checked');
  writePage(s.root, [['Lend a title', 'checked', 'ex-i0'], ['Find a title', 'planned', 'ex-i1, ex-i2']]);
  const checked = await s.day('21', 'brief');
  assert.deepEqual(await s.brief('21'), []);
  assert.match(checked, /^Since yesterday: /);
  await s.day('21', 'today');
  // checked to live: to be checked again
  s.mark('i0', 'live');
  writePage(s.root, [['Lend a title', 'live', 'ex-i0'], ['Find a title', 'planned', 'ex-i1, ex-i2']]);
  assert.deepEqual(await s.brief('22'), ['To be checked again: Lend a title.']);
  await s.day('22', 'today');
  // half installed is not new: one item checked, one merged only
  s.mark('i1', 'checked'); s.mark('i2', 'merged');
  writePage(s.root, [['Lend a title', 'live', 'ex-i0'], ['Find a title', 'checked', 'ex-i1, ex-i2']]);
  assert.deepEqual(await s.brief('23'), ['Built, waits to be installed: Find a title.']);
  await s.day('23', 'today');
  assert.deepEqual(DP.latest(s.root, '2026-10-23').page[1], { state: 'merged', items: { 'ex-i1': 'checked', 'ex-i2': 'merged' } });
  assert.deepEqual(await s.brief('24'), [], 'said already');
  s.mark('i2', 'checked');
  assert.deepEqual(await s.brief('24'), ['New in your product: Find a title.']);
  await s.day('24', 'today');
  // reworded, one more item on a running row, joined, split, one item in two rows: nothing, that day and the next
  s.mark('i4', 'merged');
  writePage(s.root, [['Lend any title', 'live', 'ex-i0, ex-i4'], ['Find', 'checked', 'ex-i1'], ['Seek', 'checked', 'ex-i2'], ['Also', 'merged', 'ex-i0']]);
  assert.deepEqual(await s.brief('25'), []);
  await s.day('25', 'today');
  assert.deepEqual(await s.brief('26'), []);
  // an old feature added by the Product Manager is not news; five new ones are two names and a count
  for (const i of [3, 5, 6, 7]) s.mark(`i${i}`, 'live');
  s.mark('i4', 'live');
  writePage(s.root, [['Old', 'live', 'ex-i5', '2026-10-01']]);
  assert.deepEqual(await s.brief('26'), []);
  writePage(s.root, ['3', '4', '5', '6', '7'].map((i) => [`Feature ${i}`, 'live', `ex-i${i}`, '2026-10-25']));
  const many = await s.day('26', 'brief');
  assert.match(many, /^New in your product: Feature 3, Feature 5 and 2 more\.$/m, many);
  assert.match(many, /^Work 6: live\.$/m, 'a feature only counted keeps its item\'s line');
  assert.doesNotMatch(many, /^Work [35]:/m);
});

test('briefing: a page written a day late is still told, and nothing is said without a page to compare', async () => {
  const s = shop();
  await s.day('18', 'today');
  s.mark('i0', 'live');
  writePage(s.root, [['Lend', 'live', 'ex-i0', '2026-10-18']]);
  assert.deepEqual(await s.brief('19'), [], 'the last plan holds nothing about the page');
  writePage(s.root, [['Lend', 'planned', 'ex-i0']]);
  await s.day('19', 'today');
  await s.day('20', 'today');
  writePage(s.root, [['Lend', 'live', 'ex-i0', '2026-10-18']]);
  assert.deepEqual(await s.brief('21'), ['New in your product: Lend.'], 'planned there, so news whatever its Since');
  fs.writeFileSync(path.join(s.root, '.delivery', 'product-map.md'), 'not a page\n');
  assert.deepEqual(await s.brief('21'), []);
  fs.rmSync(path.join(s.root, '.delivery', 'product-map.md'));
  assert.deepEqual(await s.brief('21'), []);
});

test('briefing: the page\'s lines never push out what waits on you', async () => {
  const s = shop();
  writePage(s.root, [['Lend', 'planned', 'ex-i0'], ['Find', 'checked', 'ex-i1']]);
  s.mark('i1', 'checked');
  await s.day('18', 'today');
  s.mark('i0', 'live'); s.mark('i1', 'live'); s.mark('i2', 'merged');
  writePage(s.root, [['Lend', 'live', 'ex-i0'], ['Find', 'live', 'ex-i1']]);
  require('./lib/owner-queue.js').add(s.root, { kind: 'signin', what: 'Sign in', where: 'the browser', steps: 'sign in' }, { instance: COS });
  const without = async (limit) => {
    const file = path.join(s.root, '.delivery', 'product-map.md');
    const text = fs.readFileSync(file, 'utf8');
    fs.rmSync(file);
    const out = await s.day('19', 'brief', '--limit', String(limit));
    fs.writeFileSync(file, text);
    return out;
  };
  for (const limit of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
    const out = await s.day('19', 'brief', '--limit', String(limit));
    assert.equal(/Waiting on you/.test(out), /Waiting on you/.test(await without(limit)), `limit ${limit}: ${out}`);
    assert.ok(out.split('\n').length <= limit, out);
  }
  const all = (await s.day('19', 'brief')).split('\n');
  assert.deepEqual(all.slice(1, 3), ['New in your product: Lend.', 'To be checked again: Find.']);
  assert.ok(all.some((l) => l.startsWith('Waiting on you')), all.join('\n'));
});

test('459t.137: a story and a fix that record their merge with no state label are news once, and the plan row holds them as merged', async () => {
  const root = makeProject();
  const beads = [storyOf('vault-s1', 'Build vault-s1: Story one'), fixOf('bug-1', '[bug] A handoff waits')];
  const d = await sinceYesterday(root, beads, {});
  for (const id of ['ex-vault-s1', 'ex-bug-1']) Object.assign(d.bd.beads.get(id).metadata, { merged_pr: '7', merged_at: '2026-10-18T12:00:00Z' });
  const first = await plan.main(['brief'], { ...d, now: '2026-10-19T08:00:00Z' });
  assert.match(first.out, /^Since yesterday: 2 changes merged, 0 live/m, first.out);
  assert.equal((await plan.main(['today'], { ...d, now: '2026-10-19T09:00:00Z' })).code, 0);
  const { states } = DP.latest(root, '2026-10-19');
  assert.deepEqual([states['ex-vault-s1'], states['ex-bug-1']], ['merged', 'merged']);
  const next = await plan.main(['brief'], { ...d, now: '2026-10-20T08:00:00Z' });
  assert.match(next.out, /^Since yesterday: nothing new merged, live or checked/m, next.out);
});

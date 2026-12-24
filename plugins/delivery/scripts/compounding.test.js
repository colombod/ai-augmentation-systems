// scripts/compounding.test.js — the three answers an item carries (what it draws on, what it leaves behind, how it
// reaches a customer): supplied by ready.js, asked for at the first `ready.js <bead> --record`, ranked with by plan.js
// select, held at the claim of a story never made ready, and read by the owner as one line for each item. Fixtures only; the last test runs the real bd where there is one.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { makeProject, memBd, shipped } = require('./testing/gate-fixture.js');
const { harness } = require('./testing/role-harness.js');
const { spawnInSession } = require('./testing/fake-procs.js');
const ready = require('./ready.js');
const plan = require('./plan.js');
const W = require('./lib/waves.js');
const B = require('./lib/budget.js');
const CW = require('./lib/compounding.js');

const TEAM = { project: 'orchard', prefix: 'or', roles: [{ id: 'delivery-lead' }, { id: 'product-manager' }, { id: 'builder', count: 2 }] };
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'init.defaultBranch=main', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const item = (id, title, over = {}) => ({ id, title, status: 'open', type: 'task', labels: [], metadata: {}, ...over });
const story = (id, title, size = 'M') => `---\nid: ${id}\ntitle: ${title}\nsurface: none\nsize: ${size}\n---\n\n## Goal\n\n${title}\n\n## Acceptance criteria\n\n1. A cook exports a recipe and every line is there.\n   - Probe: the file has all lines; where: local; by: test\n\n## Files and modules\n\n| Path | What to do |\n| :-- | :-- |\n| \`recipes.txt\` | modify |\n\n## Impact decisions\n\n| Feature | Decision | Relation | Evidence |\n| - | - | - | - |\n| recipe-list | accept | extends | recipes.txt:1 read |\n`;
const CARD = { draws_on: 'or-52 (recipe scaling)', leaves_behind: 'or-90', reaches: 'the print button on the recipe page' };
const MENU = { draws_on: 'recipe-list', leaves_behind: 'one-off: a cook plans the whole week in one sitting', reaches: 'ask the two cooks who asked for a menu' };
const BUG = { draws_on: 'recipe-list', reaches: 'ask the cook who reported it' };
const withStory = (id, title, answers, over = {}) => item(id, title, { ...over, metadata: { story_file: `${id}.md`, ...(answers ? { answers } : {}), ...(over.metadata || {}) } });
const beads = ({ card, menu, bug } = {}) => [
  shipped(item('or-52', 'Scale a recipe', { status: 'closed' }), 'verified'),
  withStory('or-80', 'Print a recipe card', card), withStory('or-90', 'Plan a weekly menu', menu),
  withStory('or-95', 'The export loses the last line', bug, { type: 'bug' }), // by hand: its size is in its story only
];
const TITLES = { 'or-80': 'Print a recipe card', 'or-90': 'Plan a weekly menu', 'or-95': 'The export loses the last line' };
function seed(root) {
  fs.writeFileSync(path.join(root, 'recipes.txt'), 'x');
  fs.writeFileSync(path.join(root, '.delivery', 'features.json'), JSON.stringify({ features: ['recipe-list', 'a', 'b'].map((id) => ({ id, name: id === 'recipe-list' ? 'the recipe list' : id, anchors: [id === 'recipe-list' ? 'recipes.txt' : `${id}.txt`], check: 'true' })) }));
  for (const f of ['a.txt', 'b.txt']) fs.writeFileSync(path.join(root, f), 'x');
  for (const [id, title] of Object.entries(TITLES)) fs.writeFileSync(path.join(root, '.delivery', 'stories', `${id}.md`), story(id, title, id === 'or-95' ? 'S' : 'M'));
  git(root, 'init', '-q'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'x');
}
function world(list, role = 'delivery-lead') {
  const root = makeProject({ checkScript: false });
  seed(root);
  const bd = memBd(list);
  const as = (roleId) => (argv, more = {}) => ready.main(argv, { cwd: root, env: {}, bd, who: { root, team: TEAM, roleId, instance: roleId }, now: '2026-12-24T10:00:00Z', ...more });
  return { root, bd, as, run: as(role) };
}
const owner = (out) => out.slice(out.indexOf('For the owner:\n') + 15, out.search(/\n\n(?:ASK THE OWNER|Nothing to ask)/));

test('ready.js --record refuses an open item while an answer is missing, with one command for all of them', async () => {
  const { bd, run, as } = world(beads({ card: { draws_on: 'or-52', reaches: 'n/a' } }));
  const command = (out) => /^Run: `node (\/\S+ready\.js|\/\S+delivery\.js ready\.js) (.*)`$/m.exec(out)[2];
  const r = await run(['or-80', '--record']);
  assert.equal(r.code, 1);
  assert.match(r.out, /^or-80: not ready/);
  assert.match(r.out, /answers-missing: what it leaves behind: missing; how it reaches a customer: "n\/a" says nothing$/m);
  assert.match(command(r.out), /^or-80 --leaves "[^"]+" --reaches "[^"]+"$/);
  assert.equal(bd.show('or-80').metadata.ready_hash, undefined);
  // a small bug is asked the first and the third only, also when only its story says how small it is
  const bug = await run(['or-95', '--record']);
  assert.match(command(bug.out), /^or-95 --draws-on "[^"]+" --reaches "[^"]+"$/);
  assert.equal(CW.lacks(item('b', 'A bug', { type: 'bug', labels: ['size-M'], size: 'S' })).length, 3);
  assert.equal(CW.lacks(item('b', 'A story', { labels: ['size-S'] })).length, 3);
  // the check alone tells it early and refuses nothing
  const pre = await run(['or-80']);
  assert.equal(pre.code, 0, pre.out);
  assert.match(pre.out, /warn R-41 answers-missing/);
  // answered, it passes and says what the owner will read
  await as('product-manager')(['or-95', '--draws-on', BUG.draws_on, '--reaches', BUG.reaches]);
  const done = await run(['or-95', '--record']);
  assert.equal(done.code, 0, done.out);
  assert.match(done.out, /\nThe owner reads: The export loses the last line: it repairs "the recipe list"\. We will ask: the cook who reported it\.$/);
  assert.ok(bd.show('or-95').metadata.ready_hash);
});

test('ready.js --record goes on for an item already made ready, in progress or recorded again', async () => {
  const G = require('./lib/gates.js');
  const hash = G.storyHash(G.parseStory(story('or-80', TITLES['or-80'])));
  for (const over of [{ status: 'in_progress' }, { metadata: { ready_hash: hash } }]) {
    const { run } = world([withStory('or-80', 'Print a recipe card', null, over)]);
    const r = await run(['or-80', '--record']);
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /answers|The owner reads/);
    const s = await run(['--sprint', 'or-80']);
    assert.equal(s.code, 0, s.out);
    assert.match(s.out, /- Print a recipe card: no reason is recorded for this one\./);
    assert.doesNotMatch(s.out, /reaches a customer/, 'what nobody was asked is not put to the owner as a no');
  }
  // parked is not under way
  for (const status of ['blocked', 'deferred']) assert.equal((await world([withStory('or-80', 'Print a recipe card', null, { status })]).run(['or-80', '--record'])).code, 1, status);
});

test('ready.js records answers: short honest ones pass, empty, placeholder and made-up ones do not', async () => {
  const { bd, run } = world(beads(), 'product-manager');
  const no = async (flag, value, why) => { const r = await run(['or-80', flag, value]); assert.equal(r.code, 1, `${flag} ${value}: ${r.out}`); assert.match(r.out, why); assert.equal(bd.show('or-80').metadata.answers, undefined, value); };
  await no('--draws-on', 'or-404', /"or-404" is not an item or a feature that exists/);
  await no('--draws-on', 'or-52, the magic engine', /"the magic engine" is not/);
  await no('--draws-on', 'or-80', /names the item itself/);
  await no('--draws-on', 'nothing', /gives no reason/);
  await no('--leaves', 'or-52', /not queued: it is done/);
  await no('--leaves', 'recipe-list', /not an item that exists/);
  for (const v of ['one-off', 'one-off: n/a', 'one-off: TBD', 'one-off: <what a customer gains by it alone>']) await no('--leaves', v, /gives no reason|says nothing/);
  for (const v of ['n/a', 'none', 'tbd', '-', '...', 'todo later', 'nobody', 'nobody yet', 'ask nobody', 'aaaaaaaa', CW.ASKS[2].hint, 'n/a n/a']) await no('--reaches', v, /gives no reason|says nothing/);
  await no('--reaches', ' ', /missing/);
  for (const v of ['checkout', 'home page', 'ask Maria', 'nobody: team only', '印刷ボタン', 'or-52 on the home page', 'see bin/print.js']) assert.equal((await run(['or-80', '--reaches', v])).code, 0, v);
  // what is right is kept, and one command asks for the rest
  const part = await run(['or-90', '--draws-on', 'recipe-list', '--leaves', 'or-404']);
  assert.equal(part.code, 1);
  assert.match(part.out, /^or-90: not complete\. Still missing: what it leaves behind: "or-404" is not an item that exists; how it reaches a customer\.\nRun: `node \S+.* or-90 --leaves "[^"]+" --reaches "[^"]+"`$/);
  assert.equal(bd.show('or-90').metadata.answers.draws_on, 'recipe-list');
  // two items may share the place where use is seen
  await run(['or-80', '--draws-on', 'or-52', '--leaves', 'or-90', '--reaches', 'home page']);
  await run(['or-90', '--leaves', 'one-off: a week in one sitting', '--reaches', 'home page']);
  assert.equal((await run(['--sprint', 'or-80', 'or-90'])).code, 0);
  assert.equal((await world(beads(), 'builder').run(['or-80', '--draws-on', 'or-52'])).code, 1, 'a builder does not answer for the product');
  // answers and --record in one command do both
  const both = world(beads());
  const one = await both.run(['or-95', '--record', '--draws-on', BUG.draws_on, '--reaches', BUG.reaches]);
  assert.equal(one.code, 0, one.out);
  assert.match(one.out, /The owner reads: The export/);
  assert.ok(both.bd.show('or-95').metadata.ready_hash);
  assert.match((await both.run(['or-80', '--record', '--draws-on', 'or-52'])).out, /answers-missing: what it leaves behind: missing; how/);
  // a title the owner could not read is asked for in the same round
  const t = world([withStory('or-80', 'Fix race in gate-push.js', null)], 'product-manager');
  assert.match((await t.as('delivery-lead')(['or-80', '--record'])).out, /or-80 --draws-on .* --leaves .* --reaches .* --name "/);
});

test('the owner never reads that a customer sees what no customer sees', async () => {
  const { run } = world(beads({ card: { ...CARD } }), 'product-manager');
  const reads = async (v) => { const r = await run(['or-80', '--reaches', v]); assert.equal(r.code, 0, `${v}: ${r.out}`); return r.out.split('. ').slice(1).join('. '); };
  for (const v of ['nobody: billing ships first', 'nobody yet: billing ships first', 'Nobody, billing ships first', 'nobody - billing ships first', 'nobody — billing ships first', 'nobody. Billing ships first', 'nobody yet, billing ships first', 'no customer: billing ships first', 'none, billing ships first', 'no one yet: billing ships first', 'no: billing ships first']) {
    assert.match(await reads(v), /^No customer will see it yet: billing ships first\.$/i, v);
    assert.equal(CW.reachesCustomer(item('x', 'X', { metadata: { answers: { reaches: v } } })), false, v);
  }
  for (const v of ['no customer sees this until billing ships', 'none of the customers see it', 'nobody sees it', 'not visible to customers', 'No customer-facing change', 'internal only', 'customers will not see it', 'it is invisible', 'it does not reach a customer', 'a refactoring, no visible change', 'ask nobody, billing ships first']) {
    assert.equal((await reads(v)).toLowerCase(), `${v.toLowerCase()}.`);
    assert.equal(CW.reachesCustomer(item('x', 'X', { metadata: { answers: { reaches: v } } })), false, v);
  }
  for (const v of ['only the team', 'the team only', 'next release']) {
    assert.match(await reads(v), /^No customer will see it yet: /, v);
    assert.equal(CW.reachesCustomer(item('x', 'X', { metadata: { answers: { reaches: v } } })), false, v);
  }
  for (const v of ['Nobody has to retype a recipe', 'Not-found page', 'the next button', 'notes page', 'no-code editor', 'nonetheless page']) assert.match(await reads(v), /^Seen in: /, v);
  assert.equal(await reads('ask Maria'), 'We will ask: Maria.');
  assert.equal(await reads('on the home page.'), 'Seen in: the home page.');
  assert.equal(await reads('the page of or-90'), 'Seen in: the page of "Plan a weekly menu".');
});

test('ready.js --sprint in a team: one line for each item, no id, and a question when no item reaches a customer', async () => {
  const { root, run } = world(beads({ card: CARD, menu: MENU, bug: BUG }));
  const r = await run(['--sprint', path.join(root, '.delivery', 'stories', 'or-80.md'), 'or-90', 'or-95']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /or-80\.md: 1\/3 live features affected: recipe-list/);
  assert.equal(owner(r.out), ['The next sprint has 3 changes:',
    '- Print a recipe card: it builds on "recipe scaling"; "Plan a weekly menu" will use it. Seen in: the print button on the recipe page.',
    '- Plan a weekly menu: it builds on "the recipe list"; worth doing by itself: a cook plans the whole week in one sitting. We will ask: the two cooks who asked for a menu.',
    '- The export loses the last line: it repairs "the recipe list". We will ask: the cook who reported it.'].join('\n'));
  assert.match(r.out, /\nNothing to ask the owner\./);
  const none = await world(beads({ card: { ...CARD, reaches: 'nobody yet: billing ships first' } })).run(['--sprint', 'or-80']);
  assert.match(none.out, /None of these reaches a customer yet\. Go ahead, or first add something customers can use\?\n\nASK THE OWNER/);
  // everything missing at once, and an item nobody made
  const lacking = await world(beads({ card: CARD })).run(['--sprint', 'or-80', 'or-90', 'or-95', 'or-404']);
  assert.equal(lacking.code, 1);
  assert.match(lacking.out, /- or-404: no such item.*\n- or-90: what it draws on: missing; .*\n {2}Run: `node .*\n- or-95: what it draws on: missing; how it reaches a customer: missing\n/);
  // a bug that builds on nothing repairs a fault; it does not start something new
  const fault = item('or-95', 'Exports crash', { type: 'bug', labels: ['size-S'], metadata: { answers: { draws_on: 'nothing: it broke last week', reaches: 'checkout' } } });
  assert.equal(CW.sentence(fault, { beadOf: () => null, featureOf: () => null }), 'Exports crash: it repairs a fault (it broke last week). Seen in: checkout.');
  // one item with no answers on record: it is not known that none reaches a customer
  const mixed = world([...beads({ card: { ...CARD, reaches: 'nobody yet: billing ships first' } }), withStory('or-81', 'Fix race in gate.js', null, { status: 'in_progress' })]);
  fs.writeFileSync(path.join(mixed.root, '.delivery', 'stories', 'or-81.md'), story('or-81', 'Fix race'));
  const some = await mixed.run(['--sprint', 'or-80', 'or-81']);
  assert.match(some.out, /- A technical change: no reason is recorded for this one\.\n\nNothing to ask the owner\..*\nThe title of or-81 is technical, .*`node .* or-81 --name "/);
  // two technical titles do not read the same twice, in the question about how much changes either
  const twin = world([...beads({ card: CARD }), ...['or-81', 'or-82'].map((id) => withStory(id, `Fix ${id}.js`, { ...CARD, draws_on: 'recipe-list' }, { status: 'in_progress' }))]);
  for (const id of ['or-81', 'or-82']) fs.writeFileSync(path.join(twin.root, '.delivery', 'stories', `${id}.md`), story(id, 'Fix').replace(/## Files and modules[\s\S]*?(?=## Impact)/, ''));
  const two = owner((await twin.run(['--sprint', 'or-80', 'or-81', 'or-82'])).out);
  assert.match(two, /\n- Print a recipe card: .*\n- A technical change \(1\): it builds on .*\n- A technical change \(2\): it builds on /);
  assert.match(two, /these touch: "A technical change \(1\)", "A technical change \(2\)"\./);
  // work it builds on that is not built says so
  const next = await world(beads({ card: { ...CARD, draws_on: 'or-90' } })).run(['--sprint', 'or-80']);
  assert.match(next.out, /it builds on "Plan a weekly menu" \(not built yet\);/);
  // how much is touched is asked about only where the product has a feature map
  const bare = world(beads({ card: CARD }));
  fs.writeFileSync(path.join(bare.root, '.delivery', 'stories', 'or-80.md'), story('or-80', 'Print').replace(/## Files and modules[\s\S]*?(?=## Impact)/, ''));
  assert.match((await bare.run(['--sprint', 'or-80'])).out, /We could not work out how much of the product these touch: "Print a recipe card"\. Start anyway\?\n\nASK THE OWNER/);
  fs.rmSync(path.join(bare.root, '.delivery', 'features.json'));
  const unmapped = await bare.run(['--sprint', 'or-80']);
  assert.doesNotMatch(unmapped.out, /work out|Not fully known|ASK THE OWNER/);
  // a technical title of other work is never shown
  const odd = item('or-1', 'Fix gate.js', {});
  assert.match(CW.sentence(item('or-2', 'Print', { metadata: { answers: { ...CARD, draws_on: 'or-1' } } }), { beadOf: (id) => (id === 'or-1' ? odd : null), featureOf: () => null }), /it builds on earlier work \(not built yet\);/);
});

test('a story never made ready is not claimed while it lacks an answer; a linked fix, work under way and a bug with no story file are', () => {
  const S = (id, over = {}) => ({ id, title: 'Import a collection', status: 'open', assignee: '', labels: ['story'], ...over, metadata: { story_file: 'vault-0n9-3.md', surface: 'S1', area: 'collection', ...(over.metadata || {}) } });
  const h = harness({ beads: { a: S('ex-a'), b: S('ex-b', { status: 'in_progress', assignee: 'dev@pc/builder-1' }), c: { id: 'ex-c', type: 'bug', labels: ['bug'] }, p: S('ex-p', { status: 'blocked', assignee: 'dev@pc/builder-1' }),
    d: S('ex-d', { type: 'bug', labels: ['bug', 'story'], metadata: { fixes: 'ex-done' } }), done: shipped(S('ex-done', { status: 'closed' }), 'merged') } });
  const claim = (inst, id, how = '--claim') => h.bash(inst, `bd update ${id} ${how}`, { run: false }).deny;
  assert.match(claim('builder-1', 'ex-a'), /claim of ex-a refused: it lacks an answer \(what it draws on: missing; [^\n]*\)\.\nTake other work, and send the Delivery Manager the command that supplies it: `node \S+.* ex-a --draws-on "[^`]+`, then `node .* ex-a --record`\.$/);
  assert.match(claim('delivery-lead', 'ex-a', '--assignee dev@pc/builder-1'), /\nRun `node .* ex-a --draws-on/);
  assert.equal(claim('delivery-lead', 'ex-b', '--assignee dev@pc/builder-2'), null, 'work under way changes hands');
  assert.equal(claim('builder-1', 'ex-p'), null, 'its holder takes blocked work up again');
  assert.match(claim('builder-2', 'ex-p'), /lacks an answer/);
  for (const id of ['ex-c', 'ex-d']) assert.equal(claim('builder-1', id), null, id);
  h.setBead('ex-a', (b) => { b.metadata.answers = CARD; });
  assert.equal(claim('builder-1', 'ex-a'), null);
});

test('an item with no story file and no answers is claimed, but not in silence: one line for the builder, and the plan lists it', () => {
  const free = (id, over = {}) => ({ id, title: 'Tidy the import page', status: 'open', assignee: '', ...over });
  const h = harness({ beads: { a: free('ex-a'), st: free('ex-st', { labels: ['story'], metadata: { story_file: 'vault-0n9-3.md', surface: 'S1', area: 'collection', answers: CARD } }), kid: free('ex-kid', { labels: ['story'], parent: 'ex-st' }),
    bug: free('ex-bug', { type: 'bug' }), spike: free('ex-spike', { labels: ['spike'] }), epic: free('ex-epic', { type: 'epic' }), up: free('ex-up'), below: free('ex-below', { type: 'bug', parent: 'ex-up', status: 'blocked' }), built: free('ex-built', { labels: ['state-merged'] }), dec: free('ex-dec', { type: 'decision' }), deck: free('ex-deck', { labels: ['decision'] }), ok: free('ex-ok', { metadata: { answers: CARD } }), fix: free('ex-fix', { labels: ['security'], metadata: { finding: 'ex-sec' } }), sec: free('ex-sec', { status: 'closed', labels: ['security', 'finding'] }) } });
  const claim = (inst, id, how = '--claim') => { const r = h.bash(inst, `bd update ${id} ${how}`, { run: false }); assert.equal(r.deny, null, id); return r.told; };
  for (const id of ['ex-a', 'ex-kid']) assert.match(claim('builder-1', id), new RegExp(`^${id} has no story file and does not say why it is worth doing now\\. Go on, and send the Delivery Manager the command that supplies it: \`node .* ${id} --draws-on [^\\n]*\`$`));
  assert.match(claim('delivery-lead', 'ex-a', '--assignee dev@pc/builder-1'), /worth doing now\. Supply it: `node /);
  for (const id of ['ex-bug', 'ex-spike', 'ex-epic', 'ex-ok', 'ex-fix', 'ex-built', 'ex-dec', 'ex-deck']) assert.equal(claim('builder-1', id), null, id);
  const select = () => h.bash('delivery-lead', `${h.script('plan.js')} select`).out;
  assert.match(select(), /\nAnswer these next [^\n]*\n- ex-a "Tidy the import page" \(P1\)\n(?:- [^\n]*\n)* {2}Run for each: `node \S+.* <item> --draws-on "/);
  assert.match(select(), /\nAnswer these next [^\n]*\n(?:- [^\n]*\n)*- ex-kid "/);
  // the command as it is printed ends it
  const r = h.bash('delivery-lead', `${h.script('ready.js')} ex-a --draws-on 'ex-sec' --leaves 'one-off: a player finds the import' --reaches 'the import page'`);
  assert.equal(r.code, 0, r.out);
  assert.equal(claim('builder-1', 'ex-a'), null);
  assert.match(select(), /\n\d\. ex-a "[^\n]*draws on ex-sec; one-off; reaches a customer/);
});

test('/delivery:sprint without a team reports the impact of its story files, as before: no tracker, no question about answers', () => {
  const root = makeProject({ checkScript: false });
  seed(root);
  fs.rmSync(path.join(root, '.delivery', 'team'), { recursive: true, force: true });
  const env = { ...process.env, PATH: path.dirname(process.execPath) + path.delimiter + '/usr/bin' + path.delimiter + '/bin' };
  const r = spawnSync(process.execPath, [path.join(__dirname, 'ready.js'), '--sprint', '.delivery/stories/or-80.md', '.delivery/stories/or-95.md', '--project', '.'], { cwd: root, env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^Impact for this sprint.*\nRead at [0-9a-f]{12} of .*\n {2}\.delivery\/stories\/or-80\.md: 1\/3 live features affected: recipe-list\n/);
  assert.match(r.stdout, /Nothing to ask the owner about impact\.\n$/);
  assert.doesNotMatch(r.stdout, /For the owner|lacks|answers/);
});

test('plan.js select ranks by what an item draws on, then what it leaves, then its reach; size only breaks ties', async () => {
  const st = (id, size, answers) => item(id, id, { labels: ['story', `size-${size}`], metadata: { area: 'recipes', ...(answers ? { answers } : {}) } });
  const base = shipped(st('or-52', 'M'), 'verified');
  const why = 'a cook plans the whole week';
  const NEW = { draws_on: `nothing: ${why}`, leaves_behind: 'or-70', reaches: 'the menu page of the app' };
  const list = [base,
    st('or-1', 'S'), // no answers: last, whatever its size
    st('or-2', 'S', NEW),
    st('or-3', 'S', { draws_on: 'or-52', leaves_behind: `one-off: ${why}`, reaches: 'nobody yet, it only moves code around' }),
    st('or-4', 'L', { draws_on: 'or-52', leaves_behind: 'or-52', reaches: 'the print button on the page' }), // finished work will not use it
    st('or-5', 'L', { draws_on: 'or-52', leaves_behind: 'or-70', reaches: 'nobody: the page ships next month' }),
    st('or-6', 'M', { draws_on: 'or-70', leaves_behind: 'or-70', reaches: 'the menu page of the app' }), // draws on what is not built
    st('or-7', 'S', { draws_on: 'or-52', leaves_behind: `one-off: ${why}`, reaches: 'the print button on the page' }),
    item('or-70', 'Weekly menu', { labels: ['story'], assignee: 'x', metadata: { area: 'recipes' } })];
  const { root } = world(list);
  const select = async (...more) => (await plan.main(['select', ...more], { who: { root, team: TEAM, roleId: 'delivery-lead', instance: 'delivery-lead' }, bd: memBd(list), budget: { set: false, table: B.table(null) } })).out;
  assert.deepEqual(JSON.parse(await select('--json')).ranked.map((x) => x.id), ['or-5', 'or-7', 'or-4', 'or-3', 'or-2', 'or-6', 'or-1']);
  const text = await select();
  assert.match(text, /or-7 .*draws on or-52; one-off; reaches a customer/);
  assert.match(text, /\nNot asked about yet \(1\): P2: 1\n/, 'five answered items are enough to choose from');
  assert.doesNotMatch(text, /Answer these next|Run for each/);
  // a linked fix stays first, a later wave stays behind the current one
  const t1 = W.rank([list[4], item('or-9', 'fix', { labels: ['bug'], metadata: { fixes: 'or-52' } })], { beads: list, fixOf: (b) => ({ ok: b.id === 'or-9', kind: 'bug', link: 'or-52' }) });
  assert.equal(t1[0].id, 'or-9');
  const waved = (id, n, a) => ({ ...st(id, 'S', a), metadata: { area: 'recipes', wave: n, ...(a ? { answers: a } : {}) } });
  const two = [waved('or-11', 1, NEW), waved('or-12', 2, { ...NEW, draws_on: 'or-52' })];
  assert.deepEqual(W.rank(two, { beads: [base, ...two] }).map((x) => x.id), ['or-11', 'or-12']);
  // work on what nobody built is worth no more than an honest "nothing", and set aside work will not use it
  const outage = { ...st('or-17', 'M', { draws_on: 'nothing: nobody can sign in', leaves_behind: `one-off: ${why}`, reaches: 'the sign-in page' }), type: 'bug', priority: 0 };
  const unbuilt = { ...st('or-18', 'S', { draws_on: 'or-70', leaves_behind: 'or-71', reaches: 'nobody: the page ships next month' }), priority: 4 };
  const parked = item('or-71', 'Later', { status: 'deferred' });
  assert.deepEqual(W.rank([unbuilt, outage], { beads: [...list, parked] }).map((x) => [x.id, x.worth]), [['or-17', [0, 1, 1]], ['or-18', [0, 1, 0]]]);
  // a small bug is not punished for the question it is not asked, also when only its story says how small it is; unanswered it gains nothing
  const small = (a) => item('or-20', 'Nobody can sign in', { type: 'bug', priority: 0, metadata: { answers: a } });
  const alone = { ...st('or-21', 'S', { draws_on: `nothing: ${why}`, leaves_behind: `one-off: ${why}`, reaches: 'nobody: the page ships next month' }), priority: 4 };
  const S = { beads: list, storyOf: (b) => (b.id === 'or-20' ? { meta: { size: 'S' } } : null) };
  assert.deepEqual(W.rank([alone, small({ draws_on: 'nothing: it broke today', reaches: 'the sign-in page' })], S).map((x) => [x.id, x.worth]), [['or-20', [0, 1, 1]], ['or-21', [0, 1, 0]]]);
  assert.deepEqual(W.rank([small()], S)[0].worth, [0, 0, 0]);
  // a P0 waits for no question; its answers then give it its place
  const p0 = (a) => ({ ...st('or-19', 'S', a), priority: 0 });
  assert.deepEqual([undefined, NEW].map((a) => W.rank([list[7], p0(a)], { beads: list })[0].id), ['or-19', 'or-7']);
  // half an answer does not pass a whole one; between equals the priority decides, before the size
  assert.deepEqual(W.rank([st('or-14', 'S', { draws_on: 'or-52' }), { ...st('or-15', 'S', NEW), priority: 2 }, { ...st('or-16', 'L', NEW), priority: 1 }], { beads: list }).map((x) => x.id), ['or-16', 'or-15', 'or-14']);
  // a small bug whose size only its story names is not asked what it leaves
  assert.doesNotMatch(W.rank([item('or-13', 'Crash', { type: 'bug' })], { beads: [], storyOf: () => ({ meta: { size: 'S' } }) })[0].supply, /--leaves/);
});

test('choosing work as the Product Manager meets it: no product checkout, most items with no story, labels copied from shipped parents', () => {
  const free = (id, title, over = {}) => ({ id, title, status: 'open', assignee: '', ...over });
  const h = harness({ beads: {
    epic: free('ex-9', 'The import', { type: 'epic', labels: ['roadmap'] }),
    done: shipped(free('ex-9.1', 'Import a collection', { status: 'closed', parent: 'ex-9', labels: ['story', 'wave-1'], metadata: { area: 'collection' } }), 'verified'),
    repair: free('ex-9.1.1', 'The last card is lost', { type: 'bug', parent: 'ex-9.1', labels: ['story', 'wave-1', 'bug', 'state-merged', 'state-verified'] }), // as bd create --parent leaves it
    other: free('ex-9.2', 'Swap two cards', { parent: 'ex-9', labels: ['story'], metadata: { area: 'trading' } }),
    bug: free('ex-b1', 'The menu hides', { type: 'bug' }), urgent: free('ex-p0', 'Nobody can sign in', { type: 'bug', priority: 0 }),
    ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`t${n}`, free(`ex-t${n}`, `Tidy page ${n}`, { priority: 2 })])),
    old: free('ex-old', 'Done long ago', { labels: ['state-merged'] }), check: shipped(free('ex-chk', 'Waits for its check', { labels: ['story'] }), 'deployed'),
    held: free('ex-held', 'Taken', { assignee: 'dev@pc/builder-1' }), spike: free('ex-sp', 'Can it', { labels: ['spike'] }), later: free('ex-late', 'After the menu'),
    d1: free('ex-d1', 'One day', { status: 'deferred' }), d2: free('ex-d2', 'One day too', { status: 'deferred', metadata: { answers: CARD } }) }, deps: [{ id: 'ex-late', blockedBy: ['ex-b1'] }] });
  fs.rmSync(path.join(h.roleDir('product-manager'), 'product'), { recursive: true });
  fs.writeFileSync(path.join(h.root, '.delivery', 'feature-map.json'), JSON.stringify({ features: [{ id: 'independent-review', name: 'Independent review', kind: 'declared', source: 'declared', anchors: [] }, { id: 'app:agent:x', kind: 'agent', source: 'derived', anchors: [] }] }));
  const pm = (script, args) => { const r = h.bash('product-manager', `${h.script(script)} ${args}`); assert.equal(r.deny, null, args); return r; };
  const first = pm('plan.js', 'select').out;
  assert.doesNotMatch(first, /ex-9\.1\.1[^\n]*new area/, 'the repair of shipped work');
  assert.match(first, /\nNo item has its answers yet\. Answer these next [^\n]*\n- ex-p0 "Nobody can sign in" \(P0\)\n/);
  assert.match(first, /\n- ex-9\.2 "Swap two cards" \(new area, P1\)\n/, 'an area somebody named and nothing was built in');
  assert.equal((first.match(/^- ex-\S+ "/gm) || []).length, 5, 'a few, not all');
  assert.equal((first.match(/Run for each|--draws-on/g) || []).length, 2, 'the command once');
  assert.match(first, /\n {2}Features it may draw on: independent-review, or a skill, command or role by its name\nNot asked about yet \(5\): P2: t2, t3, t4, t5, t6\n/);
  assert.match(first, /\nLeft out:\n- shipped[^\n]*\(2\): old, chk\n- held by someone \(1\): held\n- a spike[^\n]*\(1\): sp\n- a group[^\n]*\(1\): 9\n- waits for other work \(1\): late\n- deferred \(2\), with their answers: d2\n/);
  for (const id of Object.keys(h.db().issues).filter((x) => !/^ex-(?:d\d|9\.1)$/.test(x))) assert.match(first, new RegExp(`\\b(?:ex-)?${id.slice(3).replace('.', '\\.')}\\b`), id);
  // an item with no story ranks as soon as it is answered, with an id as the list prints it and a feature of the map
  const part = pm('ready.js', 'ex-t6 --draws-on magic --leaves "t5 (the last page)"');
  assert.equal(part.code, 1);
  assert.match(part.out, /^ex-t6: not complete\. Still missing: what it draws on: "magic" is not an item or a feature that exists; how it reaches a customer\.\nFeatures it may draw on: independent-review, [^\n]*\nRun: /);
  const done = pm('ready.js', 'ex-t6 --draws-on independent-review --reaches "the front page"');
  assert.equal(done.code, 0, done.out);
  assert.equal(done.out, 'ex-t6: complete.\nThe owner reads: Tidy page 6: it builds on "Independent review"; "the last page" will use it. Seen in: the front page.');
  assert.equal(h.db().issues['ex-t6'].metadata.answers.leaves_behind, 'ex-t5 (the last page)');
  const second = pm('plan.js', 'select').out;
  assert.match(second, /:\n1\. ex-t6 "Tidy page 6" \(P2\): draws on independent-review; ex-t5 will use it; reaches a customer\nAnswer these next/);
  assert.equal((second.match(/^- ex-\S+ "/gm) || []).length, 4, 'one less is asked');
  // work drawn on that nobody built is no investment, story or not
  pm('ready.js', 'ex-t5 --draws-on t4 --leaves "one-off: a page people can read" --reaches "the front page"');
  assert.match(pm('plan.js', 'select').out, /\n2\. ex-t5 [^\n]*draws on ex-t4 \(not built yet\)/);
  // finished work gets a plain name and no other question
  assert.equal(pm('ready.js', 'ex-9.1 --name "Bringing your cards in"').out, 'ex-9.1: complete.\nThe owner reads: Bringing your cards in');
  // the Delivery Manager's record takes what was answered or planned, never an item nobody chose
  const none = harness({ beads: { a: free('ex-a', 'Tidy') } });
  assert.doesNotMatch(none.bash('delivery-lead', `${none.script('plan.js')} select --record`).out, /Recorded the selection/);
  assert.match(h.bash('delivery-lead', `${h.script('plan.js')} select --record`).out, /Recorded the selection on ex-p0\./, 'an urgent bug waits for no question');
  h.setBead('ex-p0', (b) => { b.status = 'closed'; });
  assert.match(h.bash('delivery-lead', `${h.script('plan.js')} select --record`).out, /Recorded the selection on ex-t6\./);
});

const realBd = (process.env.PATH || '').split(path.delimiter).map((d) => path.join(d, 'bd')).find((f) => fs.existsSync(f) && !f.startsWith(path.join(__dirname, 'testing')));
test('the real bd: a sprint of bugs with hand-linked story files is stopped at --record, answered with the printed command, passed and claimed', { skip: realBd ? false : 'no bd on this machine' }, (t) => {
  const root = makeProject({ checkScript: false });
  const h = harness({ root });
  seed(root);
  const env = { ...process.env, PATH: `${path.dirname(realBd)}${path.delimiter}${process.env.PATH}`, BEADS_DIR: path.join(root, '.beads'), HOME: path.join(root, 'home') };
  delete env.TEST_CLOCK_OFFSET_MS; // the real bd stamps the real time
  fs.mkdirSync(env.HOME);
  const bd = (...a) => { const r = spawnSync(realBd, a, { cwd: root, env, encoding: 'utf8' }); assert.equal(r.status, 0, `bd ${a.join(' ')}: ${r.stderr}`); return r.stdout; };
  bd('init', '--prefix', 'or', '--skip-agents', '--skip-hooks');
  const bugs = [['or-1', 'The export loses the last line'], ['or-2', 'goal.js crashes on a field it does not know']];
  for (const [id, title] of bugs) {
    bd('create', '--id', id, '--title', title, '--type', 'bug', '--silent');
    fs.writeFileSync(path.join(root, '.delivery', 'stories', `${id}.md`), story(id, title, 'S'));
    bd('update', id, '--set-metadata', `story_file=${id}.md`);
  }
  require('./lib/launcher.js').ensureLauncher(root, path.join(__dirname, '..'));
  for (const inst of ['delivery-lead', 'product-manager']) { // the product each role reads the features of
    const product = path.join(h.roleDir(inst), 'product');
    fs.cpSync(path.join(root, 'recipes.txt'), path.join(product, 'recipes.txt'));
    fs.cpSync(path.join(root, '.delivery', 'features.json'), path.join(product, '.delivery', 'features.json'), { recursive: true });
    git(product, 'add', '-A'); git(product, 'commit', '-qm', 'recipes');
  }
  // the role's own hook judges the command, then it runs in that role's session: from its folder, or from cwd
  const act = (inst, command, cwd) => {
    const hook = h.settings(inst).hooks.PreToolUse[0].hooks[0];
    assert.equal(require('./lib/role-hook.js').ensureStub(root, path.join(__dirname, '..')), null);
    const opts = { env: { ...env, BEADS_ACTOR: `dev@pc/${inst}`, CLAUDE_PLUGIN_ROOT: path.join(__dirname, '..') }, cmdCwd: cwd || h.roleDir(inst) };
    const g = spawnInSession(h.roleDir(inst), hook.command, hook.args, { ...opts, input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: opts.cmdCwd }) });
    const denied = g.stdout.trim() ? JSON.parse(g.stdout).hookSpecificOutput.permissionDecisionReason : null;
    const r = denied ? { status: 'refused', stdout: denied, stderr: '' } : spawnInSession(h.roleDir(inst), 'bash', ['-c', command], opts);
    const out = `${r.stdout}${r.stderr}`.trim();
    t.diagnostic(`[${inst}] $ ${command}\n${out}\n(${r.status})`);
    return { code: r.status, out };
  };
  const printed = (out) => /Run: `([^`]+)`/.exec(out)[1];
  const R = `node ${path.join(__dirname, 'ready.js')}`;
  for (const [i, [id]] of bugs.entries()) {
    const held = act('delivery-lead', `${R} ${id} --record`);
    assert.equal(held.code, 1, held.out);
    assert.match(held.out, /answers-missing/);
    const command = printed(held.out);
    if (!i) assert.match(act('builder-1', `bd update ${id} --claim`).out, /claim of or-1 refused: it lacks an answer/);
    assert.doesNotMatch(command, /--leaves/);
    assert.equal(/--name/.test(command), i === 1);
    // as printed, from the role's folder and from the project, it runs: its own hints are refused as placeholders
    for (const cwd of [undefined, root]) assert.match(act('product-manager', command, cwd).out, /says nothing|gives no reason/);
    const say = { 'draws-on': 'recipe-list', reaches: 'ask Maria', name: 'Asking about an unknown field works' };
    const filled = command.replace(/--(draws-on|reaches|name) "[^"]*"/g, (m, k) => `--${k} "${say[k]}"`);
    const answered = act('product-manager', filled, i ? root : undefined);
    assert.equal(answered.code, 0, answered.out);
    const passed = act('delivery-lead', `${R} ${id} --record`, i ? root : undefined);
    assert.equal(passed.code, 0, passed.out);
    assert.match(passed.out, /\nThe owner reads: .*: it repairs "the recipe list"\. We will ask: Maria\.$/);
  }
  assert.equal(act('delivery-lead', `${R} --sprint or-1 or-2`).code, 0);
  assert.equal(act('builder-1', 'bd update or-1 --claim').code, 0);
  assert.equal(JSON.parse(bd('show', 'or-1', '--json'))[0].status, 'in_progress');
  const again = act('delivery-lead', `${R} or-1 --record`);
  assert.equal(again.code, 0, again.out);
});

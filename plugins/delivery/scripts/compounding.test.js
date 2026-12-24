// scripts/compounding.test.js — the three answers an item carries (what it draws on, what it leaves behind, how it
// reaches a customer): supplied by ready.js, asked for at the first `ready.js <bead> --record`, ranked with by plan.js
// select, and read by the owner as one line for each item. Fixtures only; the last test runs the real bd where there is one.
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
    assert.match(s.out, /- Print a recipe card: this was agreed before\./);
  }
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
  for (const v of ['n/a', 'none', 'tbd', '-', '...', 'todo later', 'nobody', 'nobody yet', 'aaaaaaaa', CW.ASKS[2].hint, 'n/a n/a']) await no('--reaches', v, /gives no reason|says nothing/);
  await no('--reaches', ' ', /missing/);
  for (const v of ['checkout', 'home page', 'ask Maria', 'nobody: team only', '印刷ボタン', 'or-52 on the home page', 'see bin/print.js']) assert.equal((await run(['or-80', '--reaches', v])).code, 0, v);
  // what is right is kept, and one command asks for the rest
  const part = await run(['or-90', '--draws-on', 'recipe-list', '--leaves', 'or-404']);
  assert.equal(part.code, 1);
  assert.match(part.out, /or-90: recorded, but it still lacks what it leaves behind: "or-404" is not an item that exists; how it reaches a customer: missing\.\nRun: `node \S+.* or-90 --leaves "[^"]+" --reaches "[^"]+"`$/);
  assert.equal(bd.show('or-90').metadata.answers.draws_on, 'recipe-list');
  // two items may share the place where use is seen
  await run(['or-80', '--draws-on', 'or-52', '--leaves', 'or-90', '--reaches', 'home page']);
  await run(['or-90', '--leaves', 'one-off: a week in one sitting', '--reaches', 'home page']);
  assert.equal((await run(['--sprint', 'or-80', 'or-90'])).code, 0);
  assert.equal((await world(beads(), 'builder').run(['or-80', '--draws-on', 'or-52'])).code, 1, 'a builder does not answer for the product');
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
  for (const v of ['no customer sees this until billing ships', 'none of the customers see it', 'nobody sees it', 'not visible to customers', 'No customer-facing change', 'internal only']) {
    assert.equal((await reads(v)).toLowerCase(), `${v.toLowerCase()}.`);
    assert.equal(CW.reachesCustomer(item('x', 'X', { metadata: { answers: { reaches: v } } })), false, v);
  }
  for (const v of ['notes page', 'no-code editor', 'nonetheless page']) assert.match(await reads(v), /^Seen in: /, v);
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
    '- Plan a weekly menu: it builds on "the recipe list"; it stands on its own (a cook plans the whole week in one sitting). We will ask: the two cooks who asked for a menu.',
    '- The export loses the last line: it repairs "the recipe list". We will ask: the cook who reported it.'].join('\n'));
  assert.match(r.out, /\nNothing to ask the owner\./);
  const none = await world(beads({ card: { ...CARD, reaches: 'nobody yet: billing ships first' } })).run(['--sprint', 'or-80']);
  assert.match(none.out, /none of these reaches a customer yet\. Go ahead, or first add something customers can use\?\n\nASK THE OWNER/);
  // everything missing at once, and an item nobody made
  const lacking = await world(beads({ card: CARD })).run(['--sprint', 'or-80', 'or-90', 'or-95', 'or-404']);
  assert.equal(lacking.code, 1);
  assert.match(lacking.out, /- or-404: no such item.*\n- or-90: what it draws on: missing; .*\n {2}Run: `node .*\n- or-95: what it draws on: missing; how it reaches a customer: missing\n/);
  // a bug that builds on nothing repairs a fault; it does not start something new
  const fault = item('or-95', 'Exports crash', { type: 'bug', labels: ['size-S'], metadata: { answers: { draws_on: 'nothing: it broke last week', reaches: 'checkout' } } });
  assert.equal(CW.sentence(fault, { beadOf: () => null, featureOf: () => null }), 'Exports crash: it repairs a fault (it broke last week). Seen in: checkout.');
  // a technical title of other work is never shown
  const odd = item('or-1', 'Fix gate.js', {});
  assert.match(CW.sentence(item('or-2', 'Print', { metadata: { answers: { ...CARD, draws_on: 'or-1' } } }), { beadOf: (id) => (id === 'or-1' ? odd : null), featureOf: () => null }), /it builds on earlier work/);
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
  assert.deepEqual(JSON.parse(await select('--json')).ranked.map((x) => x.id), ['or-5', 'or-7', 'or-4', 'or-3', 'or-6', 'or-2', 'or-1']);
  const text = await select();
  assert.match(text, /or-7 .*draws on or-52; one-off; reaches a customer/);
  assert.match(text, /Answers missing[^\n]*\n- or-1: what it draws on: missing; [^\n]*\n {2}Run: `node \/\S+(?: ready\.js|\/ready\.js) or-1 --draws-on/);
  assert.equal((text.match(/^- or-\d+: what it/gm) || []).length, 1);
  // a linked fix stays first, a later wave stays behind the current one
  const t1 = W.rank([list[4], item('or-9', 'fix', { labels: ['bug'], metadata: { fixes: 'or-52' } })], { beads: list, fixOf: (b) => ({ ok: b.id === 'or-9', kind: 'bug', link: 'or-52' }) });
  assert.equal(t1[0].id, 'or-9');
  const waved = (id, n, a) => ({ ...st(id, 'S', a), metadata: { area: 'recipes', wave: n, ...(a ? { answers: a } : {}) } });
  const two = [waved('or-11', 1, NEW), waved('or-12', 2, { ...NEW, draws_on: 'or-52' })];
  assert.deepEqual(W.rank(two, { beads: [base, ...two] }).map((x) => x.id), ['or-11', 'or-12']);
  // a small bug whose size only its story names is not asked what it leaves
  assert.doesNotMatch(W.rank([item('or-13', 'Crash', { type: 'bug' })], { beads: [], storyOf: () => ({ meta: { size: 'S' } }) })[0].supply, /--leaves/);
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

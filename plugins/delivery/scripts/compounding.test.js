// scripts/compounding.test.js — the three answers every item of a sprint carries (what it draws on, what it leaves
// behind, how it reaches a customer): supplied by ready.js, ranked with by plan.js select, asked for when a sprint is
// declared, and held at the push of an undeclared package and at the claim of a new story. Fixtures only.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { makeProject, memBd, shipped } = require('./testing/gate-fixture.js');
const { harness } = require('./testing/role-harness.js');
const ready = require('./ready.js');
const plan = require('./plan.js');
const W = require('./lib/waves.js');
const B = require('./lib/budget.js');
const CW = require('./lib/compounding.js');

const TEAM = { project: 'orchard', prefix: 'or', roles: [{ id: 'delivery-lead' }, { id: 'product-manager' }, { id: 'builder', count: 2 }] };
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'init.defaultBranch=main', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const item = (id, title, over = {}) => ({ id, title, status: 'open', type: 'task', labels: [], metadata: {}, ...over });
const CARD = { draws_on: 'or-52 (recipe scaling)', leaves_behind: 'or-90', reaches: 'the print button on the recipe page' };
const MENU = { draws_on: 'recipe-list', leaves_behind: 'one-off: a cook plans the whole week in one sitting', reaches: 'ask the two cooks who asked for a menu' };
const beads = (answers = {}) => [
  shipped(item('or-52', 'Scale a recipe', { status: 'closed' }), 'verified'),
  item('or-80', 'Print a recipe card', { metadata: answers.card ? { answers: answers.card } : {} }),
  item('or-90', 'Plan a weekly menu', { metadata: answers.menu ? { answers: answers.menu } : {} }),
  item('or-95', 'The export loses the last line', { type: 'bug', labels: ['bug', 'size-S'], metadata: answers.bug ? { answers: answers.bug } : {} }),
];
function world(list, role = 'delivery-lead') {
  const root = makeProject({ checkScript: false });
  fs.writeFileSync(path.join(root, 'recipes.txt'), 'x');
  fs.writeFileSync(path.join(root, '.delivery', 'features.json'), JSON.stringify({ features: [{ id: 'recipe-list', name: 'the recipe list', anchors: ['recipes.txt'] }] }));
  git(root, 'init', '-q'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'x');
  const bd = memBd(list);
  const who = { root, team: TEAM, roleId: role, instance: role };
  const run = (argv, more = {}) => ready.main(argv, { cwd: root, env: {}, bd, who, now: '2026-12-24T10:00:00Z', ...more });
  return { root, bd, run };
}
const pack = (root, rows, name = '3-cards.md') => {
  const file = path.join(root, '.delivery', 'sprints', name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `# Sprint 3\n\n## Scope\n\n| Order | Story | Path | Depends on | Size |\n| :-- | :-- | :-- | :-- | :-- |\n${rows.map((r, i) => `| ${i + 1} | ${r} | | or-52 | S |`).join('\n')}\n\n**Deliberately excluded**\n\n| Story | Why |\n| :-- | :-- |\n| or-95 | later |\n\n## Working agreement\n`);
  return path.join('.delivery', 'sprints', name);
};

test('ready.js --sprint refuses while an item lacks an answer: every item, every missing answer and the command, at once', async () => {
  const { run } = world(beads({ card: { draws_on: 'or-52', reaches: 'n/a' } }));
  const r = await run(['--sprint', 'or-80', 'or-90', 'or-95']);
  assert.equal(r.code, 1);
  const said = r.out.replace(/`node \S+ready\.js/g, '`READY');
  assert.equal(said.split('\n')[0], 'The sprint is not declared: 3 of 3 items lack an answer.');
  assert.match(said, /^- or-80: what it leaves behind: missing; how it reaches a customer: "n\/a" does not say anything$/m);
  assert.match(said, /^ {2}Run: `READY or-80 --leaves "[^"]+" --reaches "[^"]+"`$/m);
  assert.match(said, /^- or-90: what it draws on: missing; what it leaves behind: missing; how it reaches a customer: missing$/m);
  // a small bug is asked the first and the third only; the same bug at another size is asked all three
  assert.match(said, /^- or-95: what it draws on: missing; how it reaches a customer: missing$/m);
  assert.equal(CW.lacks(item('b', 'x', { type: 'bug', labels: ['size-M'] })).length, 3);
  assert.equal(CW.lacks(item('b', 'x', { labels: ['size-S'] })).length, 3, 'a small story is no bug');
  const none = await run(['--sprint', 'or-80', 'or-404']);
  assert.match(none.out, /- "or-404": no such item/);
});

test('ready.js --sprint shows the owner one plain sentence for each item, with no id', async () => {
  const { run } = world(beads({ card: CARD, menu: MENU, bug: { draws_on: 'recipe-list', reaches: 'the cook who reported the missing line' } }));
  const r = await run(['--sprint', 'or-80', 'or-90', 'or-95']);
  assert.equal(r.code, 0, r.out);
  const owner = r.out.slice(r.out.indexOf('For the owner:'));
  assert.ok(owner.startsWith(['For the owner:', 'The next sprint has 3 changes:',
    '- Print a recipe card: it builds on "recipe scaling", "Plan a weekly menu" will use it and this is how we will see customers use it: the print button on the recipe page.',
    '- Plan a weekly menu: it builds on "the recipe list", it is worth doing by itself (a cook plans the whole week in one sitting) and this is how we will see customers use it: ask the two cooks who asked for a menu.',
    '- The export loses the last line: it builds on "the recipe list" and this is how we will see customers use it: the cook who reported the missing line.', ''].join('\n')), owner);
  assert.doesNotMatch(owner.split('\n').slice(1, 5).join('\n'), /or-\d/);
});

test('ready.js --sprint: a sprint that reaches no customer waits for the owner\'s word about that sprint', async () => {
  const { run } = world(beads({ card: { ...CARD, reaches: 'nobody: the page it stands on ships next month' } }));
  const no = await run(['--sprint', 'or-80']);
  assert.equal(no.code, 1);
  assert.match(no.out, /None of these reaches a customer yet\. Go ahead with them anyway/);
  assert.match(no.out, /\nThe sprint is not declared: no item reaches a customer\. ASK THE OWNER/);
  const says = (scope, source = 'human') => () => ({ ok: true, chain: [{ kind: 'decision', scope: { beads: scope }, quote: 'yes' }, { kind: 'input', source, text: 'yes' }] });
  const asked = (v) => run(['--sprint', 'or-80', '--owner-record', 'dec-x-1'], { verifyRecord: v });
  assert.equal((await asked(says(['or-80']))).code, 0, 'the owner overrules it');
  assert.match((await asked(says(['or-12']))).out, /not about this sprint/);
  assert.match((await asked(says(['or-80'], 'peer'))).out, /not the owner's words/);
  const { run: mixed } = world(beads({ card: { ...CARD, reaches: 'nobody: the page it stands on ships next month' }, menu: MENU }));
  assert.equal((await mixed(['--sprint', 'or-80', 'or-90'])).code, 0, 'one item that reaches a customer is enough');
});

test('ready.js --sprint --package declares the items of the scope table and writes it into the package', async () => {
  const { root, run } = world(beads({ card: CARD }));
  const file = pack(root, ['or-80']);
  const read = () => fs.readFileSync(path.join(root, file), 'utf8');
  assert.equal(CW.declared(read()), false);
  const r = await run(['--sprint', '--package', file]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Declared in .*3-cards\.md: or-80\./, 'neither the excluded nor the depended-on item is taken');
  assert.ok(CW.declared(read()));
  assert.match(read(), /For the owner:\nThe next sprint has one change:\n- Print a recipe card/);
  await run(['--sprint', '--package', file]);
  assert.equal(read().match(/For the owner:/g).length, 1, 'declared again, written once');
  // an item added afterwards undoes the declaration, and is asked for its answers
  fs.writeFileSync(path.join(root, file), read().replace('| 1 | or-80 |', '| 0 | or-90 | | | M |\n| 1 | or-80 |'));
  assert.equal(CW.declared(read()), false);
  assert.match((await run(['--sprint', '--package', file])).out, /- or-90: what it draws on: missing/);
  const made = pack(root, ['or-80', 'or-404 a thing nobody made'], '4-x.md');
  assert.match((await run(['--sprint', '--package', made])).out, /"2 \| or-404 a thing nobody made \| S": no such item/);
  assert.equal(CW.declared(fs.readFileSync(path.join(root, made), 'utf8')), false);
  const { root: r2, run: asPm } = world(beads({ card: CARD }), 'product-manager');
  assert.match((await asPm(['--sprint', '--package', pack(r2, ['or-80'])])).out, /Delivery Manager/);
});

test('ready.js records an answer only when what it names exists and it says something', async () => {
  const { bd, run } = world(beads(), 'product-manager');
  const no = async (flag, value, why) => { const r = await run(['or-80', flag, value]); assert.equal(r.code, 1, `${flag} ${value}: ${r.out}`); assert.match(r.out, why); assert.equal((bd.show('or-80').metadata.answers || {}).at, undefined, value); };
  await no('--draws-on', 'or-404', /"or-404" is neither an item nor a feature that exists/);
  await no('--draws-on', 'the magic engine', /neither an item nor a feature/);
  await no('--draws-on', 'or-52, or-404', /or-404/);
  await no('--draws-on', 'or-80', /names the item itself/);
  await no('--draws-on', 'nothing', /does not say anything/);
  await no('--leaves', 'or-52', /not queued: it is done/);
  await no('--leaves', 'recipe-list', /not an item that exists/);
  for (const v of ['one-off', 'one-off: n/a', 'one-off: TBD', 'one-off: <what a customer gains>']) await no('--leaves', v, /does not say anything/);
  for (const v of ['n/a', 'N/A', 'none', 'tbd', '-', '...', 'todo later', 'nobody', 'aaaaaaaaaaaaaaaa', '<where its use will be seen>', 'n/a n/a n/a n/a n/a']) await no('--reaches', v, /does not say anything|missing/);
  await no('--reaches', 'see or-52 on the page of recipes', /no ids/);
  await no('--reaches', 'the output of bin/print.js on the page', /no ids/);
  await no('--reaches', `the page ${'and the page '.repeat(20)}`, /longer than 200/);
  const part = await run(['or-80', '--draws-on', 'recipe-list, or-52 (recipe scaling)']);
  assert.equal(part.code, 0, part.out);
  assert.match(part.out, /still missing: what it leaves behind: missing; how it reaches a customer: missing/);
  const all = await run(['or-80', '--leaves', 'or-90', '--reaches', 'the print button on the recipe page']);
  assert.match(all.out, /The owner reads: Print a recipe card: it builds on "the recipe list" and "recipe scaling",/);
  assert.equal(bd.show('or-80').metadata.answers.by, 'product-manager');
  assert.equal(CW.problem(CW.ASKS[2], 'レシピ画面の印刷ボタン', item('x', 'x')), null, 'an answer in another script counts');
  const builder = world(beads(), 'builder');
  assert.equal((await builder.run(['or-80', '--draws-on', 'or-52'])).code, 1, 'a builder does not answer for the product');
});

test('ready.js --sprint refuses one answer copied to several items, and a title the owner could not read', async () => {
  const { run } = world(beads({ card: { ...CARD, leaves_behind: MENU.leaves_behind }, menu: { ...MENU, reaches: 'The print button, on the recipe page!' } }));
  const r = await run(['--sprint', 'or-80', 'or-90']);
  assert.equal(r.code, 1);
  assert.match(r.out, /- or-90: what it leaves behind: the same words as for or-80; .*how it reaches a customer: the same words as for or-80/);
  const t = world([...beads(), item('or-81', 'Fix race in gate-push.js', { metadata: { answers: { ...CARD } } })], 'product-manager');
  assert.match((await t.run(['--sprint', 'or-81'])).out, /- or-81: its name in plain words: .*\n.* or-81 --name "/);
  assert.match((await t.run(['or-81', '--name', 'Printing twice works'])).out, /The owner reads: Printing twice works: /);
});

test('plan.js select ranks by what an item draws on, then what it leaves, then its reach; size only breaks ties', async () => {
  const story = (id, size, answers) => item(id, id, { labels: ['story', `size-${size}`], metadata: { area: 'recipes', ...(answers ? { answers } : {}) } });
  const base = shipped(story('or-52', 'M'), 'verified');
  const why = 'a cook plans the whole week';
  const NEW = { draws_on: `nothing: ${why}`, leaves_behind: 'or-70', reaches: 'the menu page of the app' };
  const list = [base,
    story('or-1', 'S'), // no answers: last, whatever its size
    story('or-2', 'S', NEW),
    story('or-3', 'S', { draws_on: 'or-52', leaves_behind: `one-off: ${why}`, reaches: 'nobody: it only moves code around' }),
    story('or-4', 'L', { draws_on: 'or-52', leaves_behind: `one-off: ${why}`, reaches: 'the print button on the page' }),
    story('or-5', 'L', { draws_on: 'or-52', leaves_behind: 'or-70', reaches: 'nobody: the page ships next month' }),
    story('or-6', 'M', { draws_on: 'or-70', leaves_behind: 'or-70', reaches: 'the menu page of the app' }), // draws on what is not built
    story('or-7', 'S', { draws_on: 'or-52', leaves_behind: `one-off: ${why}`, reaches: 'the print button on the page' }),
    item('or-70', 'Weekly menu', { labels: ['story'], assignee: 'x', metadata: { area: 'recipes' } })];
  const { root } = world(list);
  const r = await plan.main(['select', '--json'], { who: { root, team: TEAM, roleId: 'delivery-lead', instance: 'delivery-lead' }, bd: memBd(list), budget: { set: false, table: B.table(null) } });
  const ranked = JSON.parse(r.out).ranked;
  assert.deepEqual(ranked.map((x) => x.id), ['or-5', 'or-7', 'or-4', 'or-3', 'or-6', 'or-2', 'or-1']);
  const text = (await plan.main(['select'], { who: { root, team: TEAM, roleId: 'delivery-lead', instance: 'delivery-lead' }, bd: memBd(list), budget: { set: false, table: B.table(null) } })).out;
  assert.match(text, /or-7 .*draws on or-52; one-off; reaches a customer/);
  assert.match(text, /Answers missing[^\n]*\n- or-1: what it draws on: missing; .*ready\.js or-1 --draws-on/);
  assert.equal((text.match(/^- or-\d+: what it/gm) || []).length, 1);
  // a linked fix stays first, a later wave stays behind the current one
  const t1 = W.rank([list[4], item('or-9', 'fix', { labels: ['bug'], metadata: { fixes: 'or-52' } })], { beads: list, fixOf: (b) => ({ ok: b.id === 'or-9', kind: 'bug', link: 'or-52' }) });
  assert.equal(t1[0].id, 'or-9');
  const waved = (id, n, a) => ({ ...story(id, 'S', a), metadata: { area: 'recipes', wave: n, ...(a ? { answers: a } : {}) } });
  const two = [waved('or-11', 1, NEW), waved('or-12', 2, { ...NEW, draws_on: 'or-52' })];
  assert.deepEqual(W.rank(two, { beads: [base, ...two] }).map((x) => x.id), ['or-11', 'or-12']);
});

test('a story made from now on is not claimed without its answers; one that was there before, or is under way, goes on', () => {
  const st = (id, over = {}) => ({ id, title: id, labels: ['roadmap', 'phase-1', 'story'], ...over, metadata: { surface: 'S1', area: 'collection', ...(over.metadata || {}) } });
  const h = harness({ beads: { 'ex-old': st('ex-old'), 'ex-new': st('ex-new', { metadata: { asks_answers: true } }), 'ex-held': st('ex-held', { status: 'in_progress', assignee: 'dev@pc/builder-1', metadata: { asks_answers: true } }) } });
  const claim = (inst, id, how = '--claim') => h.bash(inst, `bd update ${id} ${how}`, { run: false }).deny;
  assert.equal(claim('builder-1', 'ex-old'), null);
  assert.equal(claim('delivery-lead', 'ex-held', '--assignee dev@pc/builder-2'), null);
  assert.match(claim('builder-1', 'ex-new'), /claim of ex-new refused: ex-new lacks an answer: what it draws on: missing/);
  assert.match(claim('delivery-lead', 'ex-new', '--assignee dev@pc/builder-1'), /\nRun `[^`]*ready\.js ex-new --draws-on/);
  h.setBead('ex-new', (b) => { b.metadata.answers = CARD; });
  assert.equal(claim('builder-1', 'ex-new'), null);
});

test('materialise marks the stories it makes as asked for their answers, and leaves the ones already there', () => {
  const M = require('./materialise.js');
  const made = memBd([item('or-old', 'Old', { parent: 'or-ph', labels: ['roadmap', 'story'], metadata: { materialised_by: 'delivery', roadmap_ref: 'x/roadmap.md@1 phase 1' } })]);
  made.depsOf = () => [];
  const b = (id, labels) => ({ id, title: id, type: 'task', parent: 'or-ph', labels, metadata: { materialised_by: 'delivery', story: id }, priority: 2, docId: id });
  M.applyPlan({ plan: { beads: [b('or-new', ['roadmap', 'story']), b('or-old', ['roadmap', 'story']), b('or-spike', ['roadmap', 'spike'])], deps: [] }, bd: made, initiative: 'x' });
  assert.deepEqual(['or-new', 'or-old', 'or-spike'].map((id) => made.show(id).metadata.asks_answers), [true, undefined, undefined]);
});

test('the push that would publish an undeclared sprint is refused; a declared one, one already published and a review are not', async () => {
  const root = makeProject({ checkScript: false });
  pack(root, ['or-1'], '1-old.md');
  fs.writeFileSync(path.join(root, '.gitignore'), 'bd-store.json\ngh-store.json\n.delivery/bin/\n');
  git(root, 'init', '-q'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'plan');
  const origin = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-origin-'));
  git(origin, 'init', '-q', '--bare');
  git(root, 'remote', 'add', 'origin', origin); git(root, 'push', '-q', 'origin', 'HEAD:main'); git(root, 'fetch', '-q', 'origin');
  const h = harness({ root, beads: { 'ex-80': { id: 'ex-80', title: 'Print a recipe card', metadata: { answers: { draws_on: 'nothing: cooks have asked for it since spring', leaves_behind: 'one-off: a cook keeps the card in the kitchen', reaches: 'the print button on the recipe page' } } } } });
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'team'); git(root, 'push', '-q', 'origin', 'HEAD:main'); git(root, 'fetch', '-q', 'origin');
  const push = (c = 'git push origin main') => h.bash('delivery-lead', `cd ${root} && ${c}`, { run: false }).deny;
  assert.equal(push(), null, 'the old package is on origin already');
  fs.writeFileSync(path.join(root, '.delivery', 'sprints', '1-old-review.md'), 'x'); fs.writeFileSync(path.join(root, '.delivery', 'sprints', '1-realign.md'), 'x');
  const file = pack(root, ['ex-80'], '2-new.md');
  assert.equal(push(), null, 'a draft that is not committed is not pushed');
  assert.match(push('git add -A && git commit -m plan && git push origin main'), /the sprint in \.delivery\/sprints\/2-new\.md is not declared, or its scope changed since\.\nRun `[^`]*ready\.js --sprint --package \.delivery\/sprints\/2-new\.md`/);
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'sprint 2');
  assert.match(push(), /2-new\.md is not declared/);
  const r = h.bash('delivery-lead', `cd ${root} && ${h.script('ready.js')} --sprint --package ${file}`);
  assert.equal(r.code, 0, r.deny || r.out);
  assert.match(push(), /2-new\.md is not declared/, 'the declaration is not in the commit yet');
  git(root, 'commit', '-qam', 'declared');
  assert.equal(push(), null);
  fs.appendFileSync(path.join(root, '.delivery', 'sprints', '1-old.md'), '\nstatus: returned\n'); git(root, 'commit', '-qam', 'old');
  assert.equal(push(), null, 'a published sprint may be edited');
});

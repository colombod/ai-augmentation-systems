// scripts/product-map.test.js — the product map (lib/owner-map.js, product-map.js): the page that says what a product
// does for its owner, whose state, day and proof the tool keeps from the items' own marks and no other word of it.
// Run with: node scripts/testing/run-tests.js scripts/product-map.test.js
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const G = require('./lib/gates.js');
const E = require('./evidence.js');
const PS = require('./lib/plan-sync.js');
const DP = require('./lib/daily-plan.js');
const M = require('./lib/owner-map.js');
const cli = require('./product-map.js');
const { makeProject, planCheck, storyBead, shipped, memBd } = require('./testing/gate-fixture.js');

const PAGE = path.join('.delivery', 'product-map.md');
const OLD = path.join('.delivery', 'initiatives', 'vault', 'feature-map.md');
const NOW = '2026-10-20T10:00:00Z';
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

const HEAD = '| Area | Feature | State | Since | Proof | Note | PRD |';
const RULE = '|---|---|---|---|---|---|---|';
const row = (feature, state, since, proof, items, note = '') => `| shelf | ${feature} | ${state} | ${since} | ${proof} | ${note} | F1 |${items ? ` <!-- items: ${items} -->` : ''}`;
// a page the tool has already run on once
const page = (...rows) => ['# What the shop does', '', 'True as of 2026-10-01. <!-- product-map -->', '', 'Words of the Product Manager.', '', HEAD, RULE, ...rows, '', '## Later', '', '| Area | Feature | How far | PRD |', '|---|---|---|---|', '| shelf | Lend a title | after ex-planned | F9 |', ''].join('\n');

// A project with an origin, the fixture's story and surface, and a tracker that reads `proven` as lib/bd.js does.
function world({ rows, text, at = PAGE, beads = [storyBead({ id: 'ex-a' })] } = {}) {
  const root = makeProject();
  for (const b of beads) if (b.metadata.story_file) planCheck(root, b);
  const team = JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'team', 'team.json'), 'utf8'));
  team.deploy_command = 'make deploy';
  fs.writeFileSync(path.join(root, '.delivery', 'team', 'team.json'), JSON.stringify(team));
  fs.mkdirSync(path.dirname(path.join(root, at)), { recursive: true });
  fs.writeFileSync(path.join(root, at), text || page(...(rows || [row('Import a collection', 'planned', '', '', 'ex-a')])));
  const origin = tmp('pm-origin-');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@t'); git(root, 'config', 'user.name', 't');
  git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'plan');
  git(root, 'remote', 'add', 'origin', origin); git(root, 'push', '-q', '-u', 'origin', 'main');
  const mem = memBd(beads);
  const bd = { ...mem, list: (o) => mem.list(o).map((b) => ((b.labels || []).includes('state-verified') ? { ...b, proven: G.provenAt(root, b) } : b)) };
  return { root, origin, bd, mem, team: { ...team, product_github: 'acme/shop' } };
}
const onMain = (w, rel = PAGE) => { try { return execFileSync('git', ['--git-dir', w.origin, 'show', `main:${rel}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (err) { return null; } };
const commits = (w) => Number(execFileSync('git', ['--git-dir', w.origin, 'rev-list', '--count', 'main'], { encoding: 'utf8' }).trim());
// a change somebody else pushes to the project's main
function elsewhere(w, change, rel = PAGE) {
  const d = tmp('pm-other-');
  execFileSync('git', ['clone', '-q', w.origin, d]);
  fs.writeFileSync(path.join(d, rel), change(fs.readFileSync(path.join(d, rel), 'utf8')));
  git(d, 'commit', '-q', '-am', 'by hand'); git(d, 'push', '-q', 'origin', 'main');
}
const cells = (text, feature) => text.split('\n').find((l) => l.includes(`| ${feature} |`)).split(/(?<!\\)\|/).map((c) => c.trim());
const shows = (w, feature = 'Import a collection') => { const c = cells(onMain(w), feature); return { state: c[3], since: c[4], proof: c[5], note: c[6] }; };
const run = (w, over = {}) => M.update(w.root, { bd: w.bd, team: w.team, now: NOW, verifyRecord: w.words, ...over });
const set = (w, id, metadata, ...states) => {
  const b = w.mem.beads.get(id);
  b.labels = [...new Set([...b.labels, ...states.map((s) => `state-${s}`)])];
  b.metadata = { ...b.metadata, ...metadata };
};
// what is installed on this machine: a clone of the product, of which the first change is installed and the second is not
const RELEASE = (() => {
  const dir = tmp('pm-claude-');
  const clone = path.join(dir, 'clone');
  execFileSync('git', ['init', '-q', '-b', 'main', clone]);
  const change = (title) => { git(clone, 'commit', '-q', '--allow-empty', '-m', title); return git(clone, 'rev-parse', 'HEAD'); };
  const has = change('the shop: lending (#6)');
  const sha = change('the shop: a release (#5)');
  const lacks = change('the shop: search (#7)');
  fs.mkdirSync(path.join(dir, 'plugins'));
  fs.writeFileSync(path.join(dir, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'shop@market': [{ scope: 'user', version: '1.0.0', gitCommitSha: sha }] } }));
  fs.writeFileSync(path.join(dir, 'plugins', 'known_marketplaces.json'), JSON.stringify({ market: { source: { repo: 'acme/shop' }, installLocation: clone } }));
  process.env.CLAUDE_CONFIG_DIR = dir;
  return { has, lacks };
})();
const mergedAt = (at) => ({ merged_pr: '7', merged_sha: RELEASE.lacks, merged_at: at });
const deployedAt = (at) => ({ deployed_sha: 'abcdef1', deployed_at: at });
const item = (id, ...states) => shipped(storyBead({ id, metadata: { story_file: undefined } }), ...states);

const who = (w) => ({ root: w.root, team: w.team, roleId: 'delivery-lead', instance: 'delivery-lead', actor: 'dev@pc/delivery-lead', roleDir: null });
const evidence = (w, at, ...argv) => E.main(argv, { cwd: w.root, env: process.env, bd: w.bd, who: who(w), now: at });
const owners = (root, id) => ({ ok: true, notes: [], chain: [{ kind: 'record', id, quote: 'yes', scope: { beads: ['ex-a'], labels: [], initiatives: [] } }, { kind: 'input', source: 'human', text: 'yes' }] });
const addPass = (w, at, n) => E.main(['add', 'ex-a', '--criterion', String(n), '--result', 'pass', '--surface', 'S1', '--sha', 'abcdef1', '--record', 'dec-delivery-lead-000001'], { cwd: w.root, env: process.env, bd: w.bd, who: who(w), now: at, verifyRecord: owners });
const criteriaOf = (w) => G.parseStory(fs.readFileSync(path.join(w.root, '.delivery', 'stories', 'vault-0n9-3.md'), 'utf8')).criteria;

test('product map: a row follows its item from merged to live to checked', () => {
  const w = world();
  const total = criteriaOf(w).length;
  // the merge: the item is marked, then the plan is brought up to date, as merge-gate.js merged does
  assert.equal(evidence(w, '2026-10-12T09:00:00Z', 'state', 'ex-a', 'merged', '--pr', '7', '--sha', 'abcdef1').code, 0);
  const sync = PS.apply(w.root, { beads: w.bd.list({ all: true }), team: w.team, now: '2026-10-12T09:00:00Z', source: { error: 'no product here' } });
  assert.match(sync.lines.join('\n'), /product map: brought up to date/);
  assert.deepEqual(shows(w), { state: 'merged', since: '2026-10-12', proof: `ex-a, 0 of ${total} criteria`, note: '' });
  const deployed = evidence(w, '2026-10-13T09:00:00Z', 'state', 'ex-a', 'deployed', '--sha', 'abcdef1');
  assert.equal(deployed.code, 0, deployed.out);
  assert.deepEqual(shows(w), { state: 'live', since: '2026-10-13', proof: `ex-a, 0 of ${total} criteria`, note: '' });
  for (let n = 1; n <= total; n++) assert.equal(addPass(w, `2026-10-1${4 + (n === total ? 1 : 0)}T09:00:00Z`, criteriaOf(w)[n - 1].n).code, 0);
  seen(w, 'ex-a', '2026-10-15');
  run(w, { now: '2026-10-15T09:00:00Z' });
  assert.deepEqual(shows(w), { state: 'checked', since: '2026-10-15', proof: `ex-a, ${total} of ${total} criteria`, note: '' });
  assert.match(onMain(w), /^# What the shop does\n\nTrue as of 2026-10-15\. <!-- product-map -->\n/);
  // the folder follows what was written, and nothing is left behind in it
  assert.equal(fs.readFileSync(path.join(w.root, PAGE), 'utf8'), onMain(w));
  assert.equal(git(w.root, 'rev-list', '--count', 'origin/main..HEAD'), '0');
  assert.deepEqual(PS.drift(w.root, {}).filter((d) => /product-map/.test(d.detail)), []);
});

test('product map: a row goes back, and a later release takes no check away', () => {
  const rows = [row('One', 'planned', '', '', 'ex-a'), row('Two', 'planned', '', '', 'ex-a, ex-b'), row('Three', 'planned', '', '', 'ex-a')];
  const w = world({ rows, beads: [item('ex-a', 'merged', 'deployed', 'verified'), item('ex-b', 'merged', 'deployed'), item('ex-z', 'merged')] });
  // a verified label whose rows are on another host stands on the recorded head
  set(w, 'ex-a', { ...mergedAt('2026-10-10T08:00:00Z'), ...deployedAt('2026-10-11T08:00:00Z') });
  seen(w);
  set(w, 'ex-b', deployedAt('2026-10-12T08:00:00Z'));
  assert.equal(run(w).ok, true);
  assert.equal(shows(w, 'One').state, 'checked');
  assert.equal(shows(w, 'Two').state, 'live', 'two deployed items, one verified');
  assert.equal(shows(w, 'Three').state, 'checked', 'an item named in two rows: both follow it');
  const before = onMain(w);
  // a release marked on another item changes nothing here
  set(w, 'ex-z', deployedAt('2026-10-19T08:00:00Z'), 'deployed');
  run(w);
  assert.equal(onMain(w), before);
  // the pass stops counting: back to live
  w.mem.beads.get('ex-a').labels = w.mem.beads.get('ex-a').labels.filter((l) => l !== 'state-verified');
  run(w);
  assert.deepEqual([shows(w, 'One').state, shows(w, 'One').since], ['live', '2026-10-11']);
  // merged again after its deploy: the state stays and the change is said to wait
  set(w, 'ex-a', mergedAt('2026-10-18T08:00:00Z'), 'verified');
  run(w);
  assert.equal(shows(w, 'One').state, 'checked');
  assert.match(shows(w, 'One').proof, /a change waits to be installed$/);
  // after its deploy: live; after its check: checked
  set(w, 'ex-a', { deployed_sha: 'bbbbbbb', deployed_at: '2026-10-19T08:00:00Z' });
  w.mem.beads.get('ex-a').labels = w.mem.beads.get('ex-a').labels.filter((l) => l !== 'state-verified');
  run(w);
  assert.deepEqual([shows(w, 'One').state, /waits/.test(shows(w, 'One').proof)], ['live', false]);
  set(w, 'ex-a', {}, 'verified');
  seen(w, 'ex-a', '2026-10-19');
  run(w);
  assert.equal(shows(w, 'One').state, 'checked');
  // a second item merged only, beside a verified one
  set(w, 'ex-b', {}, 'verified');
  seen(w, 'ex-b');
  set(w, 'ex-b', { merged_sha: RELEASE.lacks });
  w.mem.beads.get('ex-b').metadata.deployed_sha = undefined;
  w.mem.beads.get('ex-b').labels = w.mem.beads.get('ex-b').labels.filter((l) => !['state-deployed', 'state-verified'].includes(l));
  run(w);
  assert.equal(shows(w, 'Two').state, 'checked');
  assert.match(shows(w, 'Two').proof, /ex-b.*; a change waits to be installed$/);
  // a cut item is not counted; open again, the state follows the marks
  set(w, 'ex-b', {}, 'cut');
  run(w);
  assert.equal(/ex-b|waits/.test(shows(w, 'Two').proof), false);
  w.mem.beads.get('ex-a').status = 'open';
  const same = onMain(w);
  run(w);
  assert.equal(onMain(w), same);
});

// a page written by hand, all of it invented: no line of the tool's own, no Note column, no comments
const HAND = [
  '# The tool shed, for whoever owns it', '',
  'Each line below is one job the shed does. The list made from code lives in `.delivery/feature-map.md`.', '',
  '**Third column:**', '- **checked**: somebody tried it.', '- **live**: switched on.', '',
  'The counter screen runs build 9f8e7d (looked on a Tuesday).', '',
  '## On the shelves', '',
  '| Area | Feature | State | Since | Proof | PRD |', '|---|---|---|---|---|---|',
  '| rack | Each tool has a peg | before the team | 2026-09-01 | nothing written down | F1 |',
  '| rack | No tool is booked out twice | live | 2026-10-10 | ex-a: tried at the counter on a busy morning | F1 |',
  '| rack | A label may read `saw \\| large` | checked | 2026-10-02 | ex-b, 3 of 3, using a box of dummy tags; one tag had faded | F2 |',
  '| desk | A borrower signs with one tap | merged | 2026-10-03 | ex-c, PR 12; the counter tablet lacks it so far | F3 |',
  '| desk | An overdue drill shows in red | checked | 2026-10-04 | ex-d: eyeballed twice, nothing on file | F3 |',
  '| desk | Past loans stay readable | before the team | before autumn | nothing written down; compare ex-a | F4 |',
  '',
  'Ladders are counted too, though no item covers them.', '',
  '## Later', '',
  '| Area | Feature | How far | PRD |', '|---|---|---|---|',
  '| desk | Nudge a slow borrower | once ex-e is in use | F9 |',
  '',
].join('\n');
const handBeads = () => [item('ex-a', 'merged', 'deployed'), item('ex-b', 'merged', 'deployed', 'verified'), item('ex-c', 'merged'), item('ex-d', 'merged', 'deployed'), item('ex-e', 'merged'), item('ex-f')];
const handWorld = (text = HAND) => {
  const w = world({ text, at: OLD, beads: handBeads() });
  set(w, 'ex-a', deployedAt('2026-10-10T08:00:00Z'));
  set(w, 'ex-b', { evidence_head: { seq: 1, hash: 'x' } });
  return w;
};
const words = (s) => s.replace(/<!--[\s\S]*?-->/g, ' ').split(/[^A-Za-z0-9`.'-]+/).map((x) => x.replace(/^\.+|\.+$/g, '')).filter(Boolean);
const lost = (before, after) => { const have = words(after); return words(before).filter((x) => { const i = have.indexOf(x); if (i < 0) return true; have.splice(i, 1); return false; }); };
const around = (text) => text.split('\n').filter((l) => !l.startsWith('|') && !l.startsWith('True as of') && l.trim()).join('\n');

test('product map: every word outside its own cells stands: an entry after the items in a row\'s comment, cap=<id> among them', () => {
  // the page keeps its own mark of the items it judged ("m=<hash>") last in the same comment
  const entry = (t, feature) => ((/<!--.*-->/.exec(t.split('\n').find((l) => l.includes(`| ${feature} |`))) || [])[0] || '').replace(/; m=[0-9a-f]+ -->$/, ' -->');
  const w = world({ rows: [row('Import a collection', 'planned', '', '', 'ex-a; cap=import-a-list'), `${row('Kept by hand', 'before the team', '2026-09-01', 'none recorded')} <!-- items: ; cap=by-hand -->`] });
  const total = criteriaOf(w).length;
  const kept = (state) => {
    assert.equal(shows(w).state, state);
    assert.deepEqual([entry(onMain(w), 'Import a collection'), entry(onMain(w), 'Kept by hand')], ['<!-- items: ex-a; cap=import-a-list -->', '<!-- items: ; cap=by-hand -->'], state);
  };
  assert.equal(evidence(w, '2026-10-12T09:00:00Z', 'state', 'ex-a', 'merged', '--pr', '7', '--sha', 'abcdef1').code, 0);
  assert.equal(run(w).ok, true);
  kept('merged');
  assert.equal(evidence(w, '2026-10-13T09:00:00Z', 'state', 'ex-a', 'deployed', '--sha', 'abcdef1').code, 0);
  kept('live');
  for (let n = 1; n <= total; n++) assert.equal(addPass(w, '2026-10-14T09:00:00Z', criteriaOf(w)[n - 1].n).code, 0);
  seen(w, 'ex-a', '2026-10-15');
  run(w);
  kept('checked');
});

test('product map: every word outside its own cells stands', () => {
  const w = handWorld();
  const states = (t) => t.split('\n').filter((l) => /^\| (rack|desk) \|/.test(l)).map((l) => l.split(/(?<!\\)\|/)[3].trim());
  assert.equal(run(w).ok, true);
  const first = onMain(w);
  // moved once, with a line in its place
  assert.match(onMain(w, OLD), /^This page moved to `\.delivery\/product-map\.md`\.\n$/);
  assert.deepEqual(states(first).sort(), states(HAND).sort(), 'the first run changes no state');
  // no word of the Product Manager is lost; the counts are the tool's own
  assert.deepEqual(lost(HAND, first).filter((x) => !['3', 'of'].includes(x)), []);
  assert.equal(around(first.replace('## Built, and nobody has checked it\n', '')), around(HAND));
  assert.equal(cells(first, 'No tool is booked out twice')[6], 'tried at the counter on a busy morning');
  assert.equal(cells(first, 'A label may read `saw \\| large`')[6], 'using a box of dummy tags; one tag had faded');
  assert.equal(cells(first, 'A borrower signs with one tap')[6], 'PR 12; the counter tablet lacks it so far');
  assert.equal(cells(first, 'No tool is booked out twice')[5], 'ex-a');
  // "before the team", a named item or not, and the planned table are as they were
  for (const l of HAND.split('\n').filter((x) => x.includes('before the team'))) {
    const c = l.split('|');
    assert.ok(first.includes([...c.slice(0, 6), ' ', ...c.slice(6)].join('|')), l);
  }
  assert.ok(first.includes('| desk | Nudge a slow borrower | once ex-e is in use | F9 |'));
  assert.match(first, /<!-- items: ex-a; m=/);
  // the Product Manager edits the same row on main between the read and the write: both stand
  set(w, 'ex-c', deployedAt('2026-10-19T08:00:00Z'), 'deployed');
  let once = true;
  const r = run(w, { beforeWrite: () => { if (once) { once = false; elsewhere(w, (t) => t.replace('A borrower signs with one tap', 'A borrower signs with a nod').replace('lacks it so far |', 'gets it on Friday |')); } } });
  assert.equal(r.ok, true, r.why);
  assert.deepEqual([shows(w, 'A borrower signs with a nod').state, /gets it on Friday/.test(onMain(w))], ['live', true]);
  assert.equal(git(w.root, 'rev-list', '--count', 'origin/main..HEAD'), '0', 'no commit is left in the project folder');
  assert.deepEqual(PS.drift(w.root, {}).filter((d) => d.kind === 'unpushed' || /product-map/.test(d.detail)), []);
  // a change not committed there is not overwritten, and is named
  const file = path.join(w.root, PAGE);
  fs.appendFileSync(file, '\nA line being written.\n');
  const main = onMain(w);
  const held = run(w);
  assert.deepEqual([held.ok, /not committed/.test(held.why), /product-map\.md/.test(held.why)], [false, true, true]);
  assert.equal(onMain(w), main);
  assert.match(fs.readFileSync(file, 'utf8'), /A line being written/);
  git(w.root, 'checkout', '-q', '--', PAGE);
  // the job runs twice at once: one change, one commit
  set(w, 'ex-e', deployedAt('2026-10-19T09:00:00Z'), 'deployed');
  set(w, 'ex-a', { ...mergedAt('2026-10-19T09:00:00Z'), ...deployedAt('2026-10-18T09:00:00Z') });
  const n = commits(w);
  let again = true;
  run(w, { beforeWrite: () => { if (again) { again = false; run(w); } } });
  assert.equal(commits(w), n + 1);
});

test('product map: what needs the Product Manager is named, never changed', () => {
  const beads = handBeads();
  const w = handWorld();
  run(w);
  const rowsOf = (t) => t.split('\n').filter((l) => l.startsWith('|')).length;
  const rows = rowsOf(onMain(w));
  const look = () => cli.main(['check'], { bd: w.bd, who: { ...who(w), roleId: 'product-manager' }, now: NOW });
  let c = look();
  assert.equal(c.code, 1);
  // shipped and in no row of the first table, one named only in a planned row; an item with no mark is not shipped
  assert.match(c.out, /ex-e .*no row/);
  assert.doesNotMatch(c.out, /ex-f|ex-a .*no row/);
  // the row the records disagree with: the page says checked, the records say live
  assert.match(c.out, /An overdue drill shows in red.*page says checked, the records say live/);
  assert.match(c.out, /text around the tables/);
  const left = cells(onMain(w), 'An overdue drill shows in red').join('|');
  run(w);
  assert.equal(cells(onMain(w), 'An overdue drill shows in red').join('|'), left, 'left alone until settled');
  // a note beside a changed state is asked for until it is read again
  set(w, 'ex-c', deployedAt('2026-10-19T08:00:00Z'), 'deployed');
  run(w);
  assert.match(look().out, /A borrower signs with one tap.*Note.*tablet lacks it/);
  elsewhere(w, (t) => t.replace('PR 12; the counter tablet lacks it so far', 'used once'));
  git(w.root, 'pull', '-q', '--ff-only');
  run(w);
  assert.doesNotMatch(look().out, /A borrower signs/);
  // none, settle
  const pm = (...argv) => cli.main(argv, { bd: w.bd, who: { ...who(w), roleId: 'product-manager' }, now: NOW });
  assert.equal(cli.main(['settle', 'ex-d'], { bd: w.bd, who: who(w), now: NOW }).code, 1, 'the Product Manager settles, no other role');
  assert.equal(pm('none', 'ex-e', '--why', 'tidying inside').code, 0);
  assert.equal(pm('settle', 'ex-d').code, 0);
  assert.equal(shows(w, 'An overdue drill shows in red').state, 'live');
  assert.equal(pm('settle', 'text').code, 0);
  c = look();
  assert.deepEqual([c.code, c.out], [0, 'product map: nothing needs the Product Manager.']);
  // ex-d's note now stands beside a state that changes again: named, and settled by the item
  set(w, 'ex-d', {}, 'verified');
  seen(w, 'ex-d', '2026-10-13');
  run(w);
  assert.match(look().out, /An overdue drill shows in red.*Note/);
  pm('settle', 'ex-d');
  assert.equal(look().code, 0);
  assert.equal(rowsOf(onMain(w)), rows, 'no row is added');
  // no page, and two pages
  const none = world();
  fs.rmSync(path.join(none.root, PAGE)); git(none.root, 'commit', '-q', '-am', 'gone'); git(none.root, 'push', '-q');
  assert.equal(run(none).ok, true);
  assert.match(cli.main(['check'], { bd: none.bd, who: who(none) }).out, /there is no page/);
  const two = handWorld();
  fs.mkdirSync(path.join(two.root, '.delivery', 'initiatives', 'other'), { recursive: true });
  fs.writeFileSync(path.join(two.root, '.delivery', 'initiatives', 'other', 'feature-map.md'), HAND);
  git(two.root, 'add', '-A'); git(two.root, 'commit', '-q', '-m', 'two'); git(two.root, 'push', '-q');
  const n = commits(two);
  const r = run(two);
  assert.equal(r.ok, false);
  assert.match(r.why, /initiatives\/other\/feature-map\.md.*initiatives\/vault\/feature-map\.md/);
  assert.equal(commits(two), n);
});

test('product map: what cannot be read changes nothing and stops nothing', () => {
  const fresh = (rows) => {
    const w = world({ rows });
    set(w, 'ex-a', mergedAt('2026-10-12T09:00:00Z'), 'merged');
    return w;
  };
  const untouched = (w, over, why) => {
    const before = [onMain(w), commits(w)];
    const r = run(w, over);
    assert.equal(r.ok, false);
    assert.match(r.why, why);
    assert.deepEqual([onMain(w), commits(w)], before);
    const brief = DP.brief(DP.facts(w.root, { bd: w.bd, team: w.team, now: NOW, gh: () => '[]', places: [], live: [] }), {});
    assert.match([].concat(brief.lines || brief).join('\n'), /could not be brought up to date; it is true as of 2026-10-01/);
  };
  // the tracker is slow, or fails
  const slow = fresh();
  untouched(slow, { bd: { list: () => { throw Object.assign(new Error('spawnSync bd ETIMEDOUT'), { code: 'ETIMEDOUT' }); } } }, /did not answer/);
  untouched(slow, { bd: { list: () => { const end = Date.now() + 1600; while (Date.now() < end); return []; } }, limitMs: 1500 }, /time/);
  // and it is made good by the next run, which takes the line away
  assert.equal(run(slow).ok, true);
  assert.equal(M.failed(slow.root), null);
  // a row with a missing cell
  const torn = fresh([row('Import a collection', 'planned', '', '', 'ex-a'), '| shelf | Half a row | live |']);
  untouched(torn, {}, /damaged/);
  // the push is refused
  const shut = fresh();
  const hook = path.join(shut.origin, 'hooks', 'pre-receive');
  fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  untouched(shut, {}, /push refused/);
  assert.equal(git(shut.root, 'rev-list', '--count', 'origin/main..HEAD'), '0');
  // main moves at each of three tries
  const busy = fresh();
  let k = 0;
  const before = commits(busy);
  const r = run(busy, { beforeWrite: () => elsewhere(busy, (t) => t.replace('Words', `Words ${++k}`)) });
  assert.deepEqual([r.ok, k, commits(busy)], [false, 3, before + 3]);
  assert.match(r.why, /three tries/);
  // the merge, the deploy and the check end as they would have, and so does the next merge
  const w = world();
  const dead = { ...w.bd, list: (o) => { if (o && o.all && dead.off) throw new Error('bd did not answer (timed out)'); return w.bd.list(o); }, off: false };
  assert.equal(evidence(w, NOW, 'state', 'ex-a', 'merged', '--pr', '7', '--sha', 'abcdef1').code, 0);
  const sync = PS.apply(w.root, { beads: null, team: w.team, now: NOW, source: { error: 'no product here' } });
  assert.match(sync.lines.join('\n'), /product map: not brought up to date/);
  assert.equal(sync.problems.some((p) => /product map/.test(p)), false, 'the page is no problem of the merge');
  fs.writeFileSync(hook.replace(shut.origin, w.origin), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const deployed = evidence(w, NOW, 'state', 'ex-a', 'deployed', '--sha', 'abcdef1');
  assert.equal(deployed.code, 0);
  assert.match(deployed.out, /^ex-a: deployed at abcdef1, not verified/);
  assert.match(deployed.out, /product map: not brought up to date \(push refused/);
  assert.deepEqual(PS.drift(w.root, {}).filter((d) => d.kind === 'unpushed' || /product-map/.test(d.detail)), []);
});

test('product map: the page made from the code is the Code map', () => {
  assert.match(PS.featureMapMd({ sha: 'a'.repeat(40), at: NOW, features: [], planned: [], history: [], analysed: 0, blind: 0 }), /^# Code map\n/);
});

const PM = (w) => ({ ...who(w), roleId: 'product-manager' });
const command = (w, ...argv) => cli.main(argv, { bd: w.bd, who: PM(w), now: NOW, verifyRecord: w.words });
const marked = (w, id, ...states) => set(w, id, { ...mergedAt('2026-10-09T08:00:00Z'), ...(states.includes('deployed') ? deployedAt('2026-10-11T08:00:00Z') : {}) }, ...states);
const unlabel = (w, id, ...states) => { const b = w.mem.beads.get(id); b.labels = b.labels.filter((l) => !states.some((s) => l === `state-${s}`)); };
const one = (cellsOf, beads = [storyBead({ id: 'ex-a' })]) => world({ rows: [row(...cellsOf)], beads });
// a page with no line of the tool's own, so the run that follows is the first one
const unrun = (...rows) => page(...rows).replace('True as of 2026-10-01. <!-- product-map -->\n\n', '');

test('product map: a True as of line written by hand is kept, and the run is still the first', () => {
  const w = handWorld(HAND.replace('## On the shelves', 'True as of 2026-09-30. Counted by hand.\n\n## On the shelves'));
  assert.equal(run(w).ok, true);
  assert.match(onMain(w), /\nTrue as of 2026-09-30\. Counted by hand\.\n/);
  assert.match(onMain(w), /\nTrue as of 2026-10-20\. <!-- product-map/);
  assert.equal(shows(w, 'An overdue drill shows in red').state, 'checked', 'the first run changes no state');
});

test('product map: Proof words that sit inside the Note are still moved there whole', () => {
  const w = one(['Lend', 'merged', '', 'ex-a: on the shelf', 'ex-a', 'not seen on the shelf']);
  marked(w, 'ex-a', 'merged');
  run(w);
  assert.equal(shows(w, 'Lend').note, 'not seen on the shelf; on the shelf');
  elsewhere(w, (t) => t.replace('ex-a, 0 of 2 criteria', 'ex-a: on the shelf'));
  git(w.root, 'pull', '-q', '--ff-only');
  run(w);
  assert.equal(shows(w, 'Lend').note, 'not seen on the shelf; on the shelf', 'the very same entry is not written twice');
});

test('product map: a day written by hand is named and kept, and what stands beside it survives', () => {
  const said = '2026-10-02 (counter only; the annex from the 5th)';
  const w = handWorld(HAND.replace('| live | 2026-10-10 |', `| live | ${said} |`).replace('| merged | 2026-10-03 |', '| merged | 2026-10-03 |'));
  run(w);
  const since = () => shows(w, 'No tool is booked out twice').since;
  assert.equal(since(), said);
  assert.equal(shows(w, 'A borrower signs with one tap').since, '2026-10-03', 'no day in the records: Since stays');
  assert.match(command(w, 'check').out, /No tool is booked out twice.*Since says 2026-10-02.*records say 2026-10-10/);
  run(w);
  assert.equal(since(), said);
  // the records move on: the new day, and the old words are in the Note
  set(w, 'ex-a', { deployed_sha: 'bbbbbbb', deployed_at: '2026-10-19T08:00:00Z' });
  run(w);
  assert.equal(since(), '2026-10-19');
  assert.ok(shows(w, 'No tool is booked out twice').note.includes(said));
});

test('product map: a row comes down at once, whatever mark another item lacks', () => {
  const beads = () => [item('ex-a', 'merged', 'deployed', 'verified'), item('ex-q')];
  const w = one(['Both', 'checked', '', '', 'ex-a, ex-q'], beads());
  marked(w, 'ex-a', 'deployed');
  seen(w);
  // labelled merged, with no record: no mark
  set(w, 'ex-q', {}, 'merged');
  run(w);
  assert.equal(shows(w, 'Both').state, 'checked', 'the row is left while nothing says less');
  unlabel(w, 'ex-a', 'verified');
  run(w);
  assert.equal(shows(w, 'Both').state, 'live');
  set(w, 'ex-a', {}, 'verified');
  run(w);
  assert.equal(shows(w, 'Both').state, 'live', 'an item with no mark stops the row from going up');
  assert.match(command(w, 'check').out, /"Both": no mark on ex-q/);
  // merged_at with no merged_sha reads as merged
  set(w, 'ex-q', { merged_pr: '8', merged_at: '2026-10-12T08:00:00Z' });
  run(w);
  assert.equal(shows(w, 'Both').state, 'checked');
});

test('product map: a row whose items are all cut says cut, and check names it', () => {
  const w = one(['Gone', 'checked', '2026-10-02', 'ex-a, 2 of 2 criteria', 'ex-a']);
  set(w, 'ex-a', {}, 'cut');
  run(w);
  assert.deepEqual([shows(w, 'Gone').state, shows(w, 'Gone').since, shows(w, 'Gone').proof], ['cut', '2026-10-02', 'ex-a']);
  assert.match(command(w, 'check').out, /"Gone": every item of this row is cut/);
});

test('product map: a count that cannot be made on this machine is not made up', () => {
  const w = one(['Far', 'checked', '2026-10-02', '', 'ex-a']);
  marked(w, 'ex-a', 'deployed');
  // the rows are on another machine: the item records their head
  set(w, 'ex-a', { evidence_head: { seq: 2, hash: 'x' } });
  run(w);
  assert.equal(shows(w, 'Far').proof, 'ex-a, count not on this machine');
  set(w, 'ex-a', {}, 'verified');
  run(w);
  assert.equal(shows(w, 'Far').proof, 'ex-a, count not on this machine', 'a waiver there cannot be read here');
  // a count made where the rows were stands while the marks are the same
  elsewhere(w, (t) => t.replace('count not on this machine', '1 of 2 criteria, 1 waived'));
  git(w.root, 'pull', '-q', '--ff-only');
  run(w);
  assert.equal(shows(w, 'Far').proof, 'ex-a, 1 of 2 criteria, 1 waived');
  set(w, 'ex-a', { deployed_at: '2026-10-19T08:00:00Z' });
  run(w);
  assert.equal(shows(w, 'Far').proof, 'ex-a, count not on this machine');
});

test('product map: a row before the team is not changed, however that is written', () => {
  const rows = [row('Old', '**before the team**', '2026-09-01', 'ex-a: by eye', 'ex-a'), row('Older', 'before the team (no checks)', '2026-09-02', 'ex-a: by ear', 'ex-a')];
  const w = world({ rows });
  marked(w, 'ex-a', 'deployed');
  run(w);
  for (const r of rows) assert.ok(onMain(w).includes(r), r);
});

test('product map: settle before the first apply settles, or says why not', () => {
  const fresh = () => handWorld();
  const w = fresh();
  assert.match(command(w, 'settle', 'ex-d').out, /ex-d is settled/);
  assert.equal(shows(w, 'An overdue drill shows in red').state, 'live');
  assert.doesNotMatch(command(w, 'check').out, /An overdue drill/);
  const nothing = fresh();
  const r = command(nothing, 'settle', 'ex-c');
  assert.deepEqual([r.code, /nothing waits to be settled for ex-c/.test(r.out), onMain(nothing)], [1, true, null]);
  const gap = one(['Both', 'checked', '', '', 'ex-a, ex-q'], [item('ex-a', 'merged', 'deployed', 'verified'), item('ex-q')]);
  set(gap, 'ex-a', deployedAt('2026-10-11T08:00:00Z'));
  seen(gap);
  assert.match(command(gap, 'settle', 'ex-a').out, /no mark on ex-q/);
});

test('product map: a second run with nothing changed writes nothing, from the first run of a page written by hand', () => {
  const w = handWorld();
  run(w);
  const first = [onMain(w), commits(w)];
  assert.equal(run(w).changed, undefined);
  assert.deepEqual([onMain(w), commits(w)], first);
});

test('product map: a listed row is left alone, and let go once page and records agree', () => {
  const w = handWorld();
  run(w);
  elsewhere(w, (t) => t.replace('| ex-d |', '| ex-d, looked at again |'));
  git(w.root, 'pull', '-q', '--ff-only');
  const line = () => onMain(w).split('\n').find((l) => l.includes('overdue drill'));
  const before = line();
  set(w, 'ex-d', deployedAt('2026-10-12T08:00:00Z'));
  run(w);
  assert.equal(line(), before);
  set(w, 'ex-d', {}, 'verified');
  seen(w, 'ex-d', '2026-10-13');
  run(w);
  assert.doesNotMatch(line(), /differs/);
  assert.doesNotMatch(command(w, 'check').out, /overdue drill.*page says/);
});

test('product map: with no remote, a commit that fails leaves the page and the index as they were', () => {
  const w = one(['Lend', 'planned', '', '', 'ex-a']);
  marked(w, 'ex-a', 'merged');
  git(w.root, 'remote', 'remove', 'origin');
  const hook = path.join(w.root, '.git', 'hooks', 'pre-commit');
  fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const before = fs.readFileSync(path.join(w.root, PAGE), 'utf8');
  const r = run(w);
  assert.deepEqual([r.ok, /git commit failed/.test(r.why)], [false, true]);
  assert.equal(fs.readFileSync(path.join(w.root, PAGE), 'utf8'), before);
  assert.equal(git(w.root, 'status', '--porcelain', '--', '.delivery/product-map.md'), '');
  fs.rmSync(hook);
  assert.equal(run(w).changed, true);
});

test('product map: check reads the page on main', () => {
  const w = one(['Lend', 'merged', '', '', 'ex-a'], [storyBead({ id: 'ex-a' }), item('ex-b', 'merged')]);
  marked(w, 'ex-a', 'merged');
  assert.match(command(w, 'check').out, /ex-b .*no row/);
  elsewhere(w, (t) => t.replace('items: ex-a', 'items: ex-a, ex-b'));
  assert.doesNotMatch(command(w, 'check').out, /ex-b .*no row/);
});

test('product map: the time limit holds the tracker and a push that hangs', () => {
  const w = one(['Lend', 'planned', '', '', 'ex-a']);
  marked(w, 'ex-a', 'merged');
  const given = [];
  const bd = { ...w.bd, setTimeout: (ms) => given.push(ms) };
  const hook = path.join(w.origin, 'hooks', 'pre-receive');
  fs.writeFileSync(hook, '#!/bin/sh\nsleep 6\n', { mode: 0o755 });
  const start = Date.now();
  const r = run(w, { bd, limitMs: 2000 });
  assert.deepEqual([r.ok, /ran out of time/.test(r.why), Date.now() - start < 5000], [false, true, true], r.why);
  assert.ok(given.length === 1 && given[0] > 0 && given[0] <= 2000, String(given));
  fs.rmSync(hook);
  run(w, { bd });
  assert.equal(given[1], 10000, 'the tracker never has more than ten of the twenty seconds');
});

test('product map: a cut and a waiver that change the verified mark change the page', () => {
  const w = world();
  marked(w, 'ex-a', 'merged', 'deployed');
  for (const c of criteriaOf(w)) addPass(w, '2026-10-14T09:00:00Z', c.n);
  seen(w);
  run(w);
  assert.equal(shows(w).state, 'checked');
  const cut = E.main(['cut', 'ex-a', '--record', 'dec-delivery-lead-000001', '--reason', 'dropped'], { cwd: w.root, env: process.env, bd: w.bd, who: who(w), now: NOW, verifyRecord: owners });
  assert.equal(cut.code, 0, cut.out);
  assert.equal(shows(w).state, 'cut');
  // a waiver given before the deploy, replaced by a later record of the owner's: the waiver under that one verifies
  const v = world();
  let replaced = false;
  const verifyRecord = (root, id) => ({ ...owners(root, id), notes: replaced && id.endsWith('1') ? [`${id} was superseded by dec-delivery-lead-000002`] : [] });
  const say = (at, ...argv) => { const r = E.main(argv, { cwd: v.root, env: process.env, bd: v.bd, who: who(v), now: at, verifyRecord }); assert.equal(r.code, 0, r.out + ' <= ' + argv.join(' ')); };
  set(v, 'ex-a', mergedAt('2026-10-09T08:00:00Z'), 'merged');
  for (const c of criteriaOf(v)) say('2026-10-10T08:00:00Z', 'waive', 'ex-a', '--criterion', String(c.n), '--record', 'dec-delivery-lead-000001', '--risk', 'small');
  replaced = true;
  say('2026-10-11T08:00:00Z', 'state', 'ex-a', 'deployed', '--sha', 'abcdef1');
  assert.equal(shows(v).state, 'live');
  for (const c of criteriaOf(v)) say('2026-10-12T08:00:00Z', 'waive', 'ex-a', '--criterion', String(c.n), '--record', 'dec-delivery-lead-000002', '--risk', 'small');
  assert.deepEqual([shows(v).state, /waived/.test(shows(v).proof)], ['live', true]);
});

test('product map: a page not pushed is not written over, and where nothing is published nothing is written', () => {
  const w = one(['Lend', 'planned', '', '', 'ex-a']);
  marked(w, 'ex-a', 'merged');
  const main = onMain(w);
  assert.equal(run(w, { env: { ...process.env, DELIVERY_NO_PUBLISH: '1' } }).ok, true);
  assert.equal(onMain(w), main);
  assert.equal(fs.readFileSync(path.join(w.root, PAGE), 'utf8'), main);
  fs.appendFileSync(path.join(w.root, PAGE), '\nA line not yet sent.\n');
  git(w.root, 'commit', '-q', '-am', 'mine');
  const r = run(w);
  assert.deepEqual([r.ok, /not pushed/.test(r.why), onMain(w)], [false, true, main]);
});

test('product map: the same deploy recorded again keeps its day', () => {
  const w = world();
  set(w, 'ex-a', mergedAt('2026-10-09T08:00:00Z'), 'merged');
  evidence(w, '2026-10-11T08:00:00Z', 'state', 'ex-a', 'deployed', '--sha', 'abcdef1');
  const before = onMain(w).replace(/True as of \S+/, '');
  assert.equal(evidence(w, '2026-10-18T08:00:00Z', 'state', 'ex-a', 'deployed', '--sha', 'abcdef1').code, 0);
  assert.equal(shows(w).since, '2026-10-11');
  assert.equal(onMain(w).replace(/True as of \S+/, ''), before);
});

test('product map: a page with CRLF keeps its line ends, and a refused push says why', () => {
  const w = handWorld(HAND.replace(/\n/g, '\r\n'));
  run(w);
  const text = onMain(w);
  assert.equal(text.split('\n').filter((l, i, all) => i < all.length - 1 && !l.endsWith('\r')).length, 0);
  assert.ok(onMain(w, OLD).endsWith('\r\n'));
  assert.equal(run(w).changed, undefined);
  fs.writeFileSync(path.join(w.origin, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  set(w, 'ex-c', deployedAt('2026-10-19T08:00:00Z'), 'deployed');
  const r = run(w);
  assert.match(r.why, /push refused: \[remote rejected\] pre-receive hook declined/);
});

test('product map: the tool knows its own line whatever follows it, and keeps one', () => {
  const own = /<!-- product-map[^>]*-->/g;
  for (const tail of [' ', '  \t', ' counted by hand']) {
    const w = one(['Lend', 'merged', '', '', 'ex-a']);
    marked(w, 'ex-a', 'merged', 'deployed');
    elsewhere(w, (t) => t.replace('<!-- product-map -->', `<!-- product-map -->${tail}`));
    git(w.root, 'pull', '-q', '--ff-only');
    run(w);
    assert.equal(onMain(w).match(own).length, 1, JSON.stringify(tail));
    assert.ok(onMain(w).includes(`True as of 2026-10-20. <!-- product-map -->${tail}\n`), JSON.stringify(tail));
    assert.equal(shows(w, 'Lend').state, 'live', 'the row is not taken for a first run');
  }
  // two such lines: one stays, and no word of the other is lost
  const w = one(['Lend', 'merged', '', '', 'ex-a']);
  marked(w, 'ex-a', 'merged');
  elsewhere(w, (t) => t.replace('Words of', 'True as of 2026-09-01. <!-- product-map -->\n\nTrue as of 2026-09-02. <!-- product-map --> by hand\n\nWords of'));
  git(w.root, 'pull', '-q', '--ff-only');
  run(w);
  assert.equal(onMain(w).match(own).length, 1);
  assert.ok(onMain(w).includes('True as of 2026-10-20. <!-- product-map -->\n\nby hand\n\nWords of the Product Manager.'), onMain(w));
});

test('product map: settle before the first apply settles a day that alone differs', () => {
  const w = handWorld(HAND.replace('| live | 2026-10-10 |', '| live | 2026-10-05 |'));
  const r = command(w, 'settle', 'ex-a');
  assert.equal(r.code, 0, r.out);
  assert.equal(shows(w, 'No tool is booked out twice').since, '2026-10-10');
});

test('product map: a push that ran out of time is told as the remote has it', () => {
  const w = one(['Lend', 'planned', '', '', 'ex-a']);
  marked(w, 'ex-a', 'merged');
  // the remote takes the page and then does not answer in time
  fs.writeFileSync(path.join(w.origin, 'hooks', 'post-receive'), '#!/bin/sh\nsleep 6\n', { mode: 0o755 });
  const r = run(w, { limitMs: 5000 });
  assert.deepEqual([r.ok, r.changed, shows(w, 'Lend').state], [true, true, 'merged'], r.why);
  assert.deepEqual(M.said({ ok: false, why: 'x', unsure: true }), ['product map: not brought up to date (x); whether the page was written is not known']);
});

test('product map: words added by hand in a State cell are kept', () => {
  const w = one(['Lend', 'live, rye only', '', '', 'ex-a']);
  marked(w, 'ex-a', 'merged', 'deployed');
  run(w);
  assert.equal(shows(w, 'Lend').state, 'live, rye only', 'the cell stands while its state does');
  set(w, 'ex-a', {}, 'verified');
  seen(w);
  run(w);
  assert.deepEqual([shows(w, 'Lend').state, shows(w, 'Lend').note], ['checked', 'rye only']);
  // settled by the Product Manager, a listed row keeps them too
  const v = handWorld(HAND.replace('| checked | 2026-10-04 |', '| checked (rye) | 2026-10-04 |'));
  command(v, 'settle', 'ex-d');
  assert.equal(shows(v, 'An overdue drill shows in red').state, 'live');
  assert.match(shows(v, 'An overdue drill shows in red').note, /\(rye\)/);
  // and such a cell comes down at once, like the bare word, whatever another item lacks
  const g = one(['Both', 'checked (rye)', '', '', 'ex-a, ex-q'], [item('ex-a', 'merged', 'deployed'), item('ex-q')]);
  run(g);
  assert.deepEqual([shows(g, 'Both').state, shows(g, 'Both').note], ['live', '(rye)']);
});

test('product map: the whole run has twenty seconds', () => {
  // a clock the tracker moves on by as long as it takes to answer
  const took = (ms) => {
    const w = one(['Lend', 'planned', '', '', 'ex-a']);
    marked(w, 'ex-a', 'merged');
    let at = 0;
    return run(w, { clock: () => at, bd: { list: (o) => { at += ms; return w.bd.list(o); } } });
  };
  assert.equal(took(19000).changed, true);
  const late = took(20001);
  assert.deepEqual([late.ok, /ran out of time/.test(late.why)], [false, true], late.why);
});

test('product map: an item and its count that Proof names are not lost beside a comment that names fewer', () => {
  const beads = () => [item('ex-a', 'merged', 'deployed'), item('ex-b', 'merged', 'deployed')];
  const first = (proof, named) => {
    const w = world({ text: unrun(row('Lend', 'live', '', proof, named)), beads: beads() });
    run(w);
    return { items: /<!-- items: ([^;]*?)(?:;| -->)/.exec(onMain(w))[1], ...shows(w, 'Lend'), w };
  };
  const fewer = first('ex-a, 2 of 2', 'ex-b');
  assert.deepEqual([fewer.items, fewer.proof, fewer.note], ['ex-b, ex-a', 'ex-b; ex-a, 2 of 2 criteria', '']);
  const both = first('ex-a, 2 of 2; ex-b', 'ex-a');
  assert.deepEqual([both.items, both.proof, both.note], ['ex-a, ex-b', 'ex-a, 2 of 2 criteria; ex-b', '']);
  // no item of the tracker: its words and its count are the Product Manager's
  const stray = first('ex-a; ex-zz, 1 of 1', 'ex-a');
  assert.deepEqual([stray.items, stray.proof, stray.note], ['ex-a', 'ex-a', 'ex-zz, 1 of 1']);
  // on a later run the comment alone says what the items are, and another item written into Proof goes to the Note
  elsewhere(stray.w, (t) => t.replace('| ex-a |', '| ex-a; ex-b, 3 of 3 |'));
  git(stray.w.root, 'pull', '-q', '--ff-only');
  run(stray.w);
  assert.deepEqual([shows(stray.w, 'Lend').proof, shows(stray.w, 'Lend').note], ['ex-a', 'ex-zz, 1 of 1; ex-b, 3 of 3']);
});

// ---------- planned rows ----------

const PHEAD = ['| Area | Feature | Where it stands | PRD |', '|---|---|---|---|'];
const planned = (feature, items, { area = 'shelf', where = 'next', prd = 'F9' } = {}) => `| ${area} | ${feature} | ${where} | ${prd} |${items ? ` <!-- items: ${items} -->` : ''}`;
const HAVE = row('Import a collection', 'live', '2026-10-05', 'ex-z', 'ex-z');
const both = (have, next, head = [HEAD, RULE]) => ['# What the shop does', '', 'True as of 2026-10-01. <!-- product-map -->', '', ...head, ...have, '', '## What is planned', '', ...PHEAD, ...next, ''].join('\n');
const done = (id, ...states) => {
  const b = item(id, ...states);
  b.metadata = { ...b.metadata, ...mergedAt('2026-10-10T08:00:00Z'), ...(states.includes('deployed') ? deployedAt('2026-10-11T08:00:00Z') : {}) };
  return b;
};
const tableRows = (text, title) => {
  const lines = text.split('\n');
  const from = title ? lines.indexOf(title) : 0;
  const at = lines.findIndex((l, i) => i >= from && /^\|---/.test(l));
  const out = [];
  for (let i = at + 1; i < lines.length && lines[i].trim(); i++) out.push(lines[i]);
  return out;
};
const have = (w) => [...tableRows(onMain(w)), ...(onMain(w).includes('## Built, and') ? tableRows(onMain(w), '## Built, and nobody has checked it') : [])];
const next = (w) => tableRows(onMain(w), '## What is planned');

test('product map: a planned row moves once, with every word', () => {
  const beads = [done('ex-z', 'merged', 'deployed'), done('ex-a', 'merged'), item('ex-b'), item('ex-c', 'cut')];
  const lend = planned('Lend a title \\| or two', 'ex-a, ex-b', { where: 'begun; half is in' });
  const other = row('Sort the shelf', 'live', '2026-10-05', 'ex-z', 'ex-z').replace('| shelf |', '| door |');
  const w = world({ text: both([HAVE, other], [lend]), beads });
  assert.equal(run(w).ok, true);
  assert.deepEqual(next(w), [lend], 'one item of two is not built: it stays');
  assert.deepEqual(M.look(w.root, { bd: w.bd, team: w.team, now: NOW }).named.unnamed, [], 'the built item of a planned row is on the page');

  set(w, 'ex-b', {}, 'cut');
  const before = commits(w);
  assert.equal(run(w).ok, true);
  assert.deepEqual(next(w), [], 'the header stays');
  assert.match(onMain(w), /## What is planned\n\n\| Area \| Feature \| Where it stands \| PRD \|\n\|---\|---\|---\|---\|\n/);
  assert.match(have(w)[1], /^\| shelf \| Lend a title \\\| or two \| merged \| 2026-10-10 \| ex-a \| was planned: begun; half is in \| F9 \| <!-- items: ex-a, ex-b; read=\w+; m=[\w+]+ -->$/);
  assert.deepEqual([have(w)[0], have(w)[2]], [HAVE, other].map((l) => have(w).find((x) => x.startsWith(l.split(' | ').slice(0, 2).join(' | ')))), 'after the last row of its area');
  assert.equal(commits(w), before + 1);
  assert.match(M.look(w.root, { bd: w.bd, team: w.team, now: NOW }).named.notes.map((n) => n.note).join(), /was planned: begun; half is in/);
  const written = onMain(w);
  assert.equal(run(w).ok, true);
  assert.equal(onMain(w), written, 'it moves once');
});

test('product map: what keeps a planned row where it is, and where one lands', () => {
  const beads = [done('ex-z', 'merged', 'deployed'), done('ex-a', 'merged'), item('ex-c', 'cut')];
  const none = planned('Nothing named', '');
  const cut = planned('All of it cut', 'ex-c');
  const same = planned('Import a collection', 'ex-a');
  const w = world({ text: both([HAVE], [none, cut, same]), beads });
  assert.equal(run(w).ok, true);
  assert.deepEqual(next(w), [none, cut, same]);
  const names = M.look(w.root, { bd: w.bd, team: w.team, now: NOW }).named.planned.map((x) => [x.feature, x.why]);
  assert.deepEqual(names, [['All of it cut', 'cut'], ['Import a collection', 'same']]);
  const out = cli.main(['check'], { cwd: w.root, env: process.env, bd: w.bd, who: { root: w.root, team: w.team, roleId: 'product-manager' }, now: NOW });
  assert.match(out.out, /"Import a collection" \(planned\): it is built, but what the owner has holds a row with the same Feature \(ex-a\)/);
  assert.match(out.out, /"All of it cut" \(planned\): every item of this row is cut \(ex-c\)/);

  // a first table without PRD: an empty cell goes, a filled one stays; an area it does not have goes to the end
  const head = ['| Area | Feature | State | Since | Proof | Note |', '|---|---|---|---|---|---|'];
  const short = '| shelf | Import a collection | live | 2026-10-05 | ex-z | | <!-- items: ex-z -->';
  const filled = planned('With a PRD', 'ex-a');
  const empty = planned('Without one', 'ex-a', { area: 'roof', prd: '', where: '' });
  const v = world({ text: both([short], [filled, empty], head), beads });
  assert.equal(run(v).ok, true);
  assert.deepEqual(next(v), [filled]);
  assert.match(have(v)[1], /^\| roof \| Without one \| merged \| 2026-10-10 \| ex-a \| *\| <!-- items: ex-a; m=/);
  assert.deepEqual(M.look(v.root, { bd: v.bd, team: v.team, now: NOW }).named.planned.map((x) => [x.why, x.lost]), [['column', ['prd']]]);
});

test('product map: a planned row moves with CRLF lines and when main moves, and a damaged second table stops only the moves', () => {
  const beads = [done('ex-z', 'merged', 'deployed'), done('ex-a', 'merged', 'deployed')];
  const w = world({ text: both([HAVE], [planned('Lend', 'ex-a')]).replace(/\n/g, '\r\n'), beads });
  let beaten = false;
  assert.equal(run(w, { beforeWrite: () => { if (!beaten) { beaten = true; elsewhere(w, (t) => `${t}\r\none more line\r\n`); } } }).ok, true);
  const text = onMain(w);
  assert.equal(text.split('| Lend |').length, 2, 'one row');
  assert.match(text, /\| Lend \| live \| 2026-10-11 \|[^\r\n]*-->\r\n/);
  assert.match(text, /one more line\r\n$/);
  assert.equal(text.replace(/\r\n/g, '').includes('\n'), false);

  const bad = both([row('Import a collection', 'planned', '', '', 'ex-z')], [planned('Lend', 'ex-a'), '| shelf | broken |']);
  const v = world({ text: bad, beads });
  assert.equal(run(v).ok, true);
  assert.equal(shows(v).state, 'live', 'the states are still written');
  assert.deepEqual(next(v), [planned('Lend', 'ex-a'), '| shelf | broken |']);
  assert.match(M.look(v.root, { bd: v.bd, team: v.team, now: NOW }).named.damaged, /line \d+ has not the 4 cells/);
});

test('product map: a row\'s cap mark, with items or without, is left as written', () => {
  const marked = [row('Import a collection', 'planned', '', '', 'ex-a; cap=import'), `${row('Lend a title', 'before the team', '', '', '')} <!-- items: ; cap=lend+share -->`, `${row('List the shelves', 'planned', '', '', '')} <!-- items: ; cap=list -->`];
  const w = world({ rows: marked });
  set(w, 'ex-a', mergedAt('2026-10-19T09:00:00Z'), 'merged');
  assert.equal(run(w).ok, true);
  assert.match(onMain(w), /<!-- items: ex-a; cap=import; m=\w+ -->/);
  for (const line of marked.slice(1)) assert.ok(onMain(w).split('\n').includes(line), line);
  assert.deepEqual(M.rowsOf(onMain(w)).map((r) => [r.feature, r.items, r.caps]), [['Lend a title', [], ['lend', 'share']], ['List the shelves', [], ['list']], ['Import a collection', ['ex-a'], ['import']]]);
});

// ---------- what was asked and does not work yet ----------
const ask = (words, items, asked = '', note = '', where = '') => `| shelf | ${words} | ${where} | ${asked} | ${note} |${items === null ? '' : ` <!-- items: ${items}${/src=/.test(items) ? '' : '; src=dec-owner-000001'} -->`}`;
const withAsks = (asks, ...rows) => page(...rows).replace('## Later', () => ['## You asked, not working yet', '', '| Area | What you asked for | Where it stands | Asked | Note |', '|---|---|---|---|---|', ...asks, '', '## Later'].join('\n'));
const bare = (id, over = {}) => ({ id, title: `Item ${id}`, status: 'open', labels: [], metadata: {}, created_at: '2026-10-08T08:00:00Z', ...over });
// what the records are about: 1 to 5 every item a test has, 6 ex-a alone, 7 nothing
const w0 = { items: [], about: (n) => (n === 6 ? ['ex-a'] : n === 7 ? [] : w0.items) };
// the owner's words behind the asks: 1 has no day, 2 was said on 1 September, 3 on 5 September; -000009 is a teammate's
const ownerWords = (root, id) => { const n = Number((/^dec-owner-0*(\d+)$/.exec(id) || [])[1]); return n && n < 10 ? { ok: true, notes: [], chain: [{ kind: 'record', id, quote: `yes, number ${n}`, scope: { beads: w0.about(n), labels: [], initiatives: [] } }, { kind: 'input', source: n === 9 ? 'teammate' : 'human', text: 'yes', ...({ 2: { ts: '2026-09-01T08:00:00Z' }, 3: { ts: '2026-09-05T08:00:00Z' } }[n] || {}) }] } : { ok: false, error: 'not found' }; };
const asksWorld = (asks, beads, ...rows) => (w0.items = beads.map((b) => b.id)) && Object.assign(world({ text: withAsks(asks, ...(rows.length ? rows : [row('Old', 'before the team', '2026-09-01', '', '')])), beads }), { words: ownerWords });
const stands = (w, words) => { const c = cells(onMain(w), words); return { where: c[3], asked: c[4], note: c[5] }; };
const pull = (w) => git(w.root, 'pull', '-q', '--ff-only');
// a pass as the reality check records it: the row, and its output, which begins with the command it ran
function pass(w, id, n, { day = '2026-10-15', command = `shop show ${id}`, by = 'reality-checker', sha = 'abcdef1', capture = true, type = 'row', more = {} } = {}) {
  const b = w.mem.beads.get(id);
  const rel = `artifacts/${id}/c${n}-${day}.txt`;
  const file = path.join(w.root, '.delivery', 'evidence', rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (capture) fs.writeFileSync(file, `${command ? `$ ${command}\n` : ''}seen\n`);
  const c = (G.storyFromBead(b) || { criteria: criteriaOf(w) }).criteria[n - 1];
  const full = G.appendEvidence(w.root, id, { type, criterion: n, criterion_hash: G.criterionHash(c), result: 'pass', sha, by, actor: `dev@pc/${by}`, at: `${day}T08:00:00Z`, arm: 'main', via: 'reality-check', tuple: { app: 'the shop command: shop show' }, ...(capture ? { capture: { path: rel } } : {}), ...more });
  b.metadata.evidence_head = full.head;
}
const CHAT = { host: 'chatgpt.com', app: 'ChatGPT web', mode: 'plain chat', install_artifact: 'connector from the shipped plugin' };
function seen(w, id = 'ex-a', day = '2026-10-11') {
  const b = w.mem.beads.get(id);
  if (!b.metadata.story_file && !G.storyFromBead(b)) b.metadata.criteria = [`a customer sees ${id}`];
  (G.storyFromBead(b) || { criteria: criteriaOf(w) }).criteria.forEach((c, i) => pass(w, id, i + 1, { day, sha: b.metadata.deployed_sha, command: 'curl -s https://chatgpt.com/c/1', more: { surface: b.metadata.surface, tuple: CHAT } }));
}
// live, with one criterion that passed on what is installed, looked at in the product
const live = (w, id, day = '2026-10-15', criteria = [`a customer sees ${id}`]) => set(w, id, { ...mergedAt(`${day}T06:00:00Z`), ...deployedAt(`${day}T07:00:00Z`), criteria }, 'merged', 'deployed');
const verify = (w, id, day = '2026-10-15') => { live(w, id, day); pass(w, id, 1, { day }); set(w, id, {}, 'verified'); };
const briefing = (w, prev, limit, now = NOW) => DP.brief(DP.facts(w.root, { bd: w.bd, team: w.team, now, verifyRecord: w.words, gh: () => '[]', places: [], live: [] }), { prev, limit });
const askedLine = (lines) => lines.find((l) => l.startsWith('You asked, not working yet'));

test('product map: where each thing you asked for stands is the tool\'s, from the records', () => {
  const w = asksWorld([
    ask('Lend to a friend', 'ex-a', '', '', 'nearly there'), ask('Search by smell', 'ex-b', '2026-09-01'), ask('Count the shelves', 'ex-c', '2026-10-30'),
    ask('Print a label', 'ex-d', 'last summer'), ask('Scan a spine', 'ex-e, ex-e1'), ask('Sort by colour', 'ex-f'), ask('Ring a bell', 'ex-g'), ask('Sing', 'ex-h; later=opera'), ask('Dance', null), ask('Fly', 'ex-nowhere'),
  ], [bare('ex-a'), bare('ex-b', { started_at: '2026-10-09T08:00:00Z', status: 'in_progress' }), bare('ex-c'), bare('ex-d'), bare('ex-e'), bare('ex-e1'), bare('ex-f', { status: 'closed', started_at: '2026-10-09T08:00:00Z' }), bare('ex-g', { status: 'deferred' }), bare('ex-h')]);
  set(w, 'ex-c', mergedAt('2026-10-12T08:00:00Z'), 'merged');
  set(w, 'ex-d', { ...mergedAt('2026-10-12T08:00:00Z'), ...deployedAt('2026-10-13T08:00:00Z') }, 'merged', 'deployed');
  verify(w, 'ex-e1');
  assert.equal(run(w).ok, true);
  const all = (x) => [x.where, x.asked, x.note];
  assert.deepEqual(all(stands(w, 'Lend to a friend')), ['not started', '2026-10-08', 'nearly there'], 'a state typed by hand goes to the Note');
  assert.deepEqual(all(stands(w, 'Search by smell')), ['started', '2026-09-01 (as written)', ''], 'an earlier day written by hand stands');
  assert.deepEqual(all(stands(w, 'Count the shelves')), ['merged. Item c: merged, names nothing to check it by', '2026-10-08', '2026-10-30'], 'a later one goes to the Note');
  assert.deepEqual(all(stands(w, 'Print a label')), ['live but not seen working. Item d: live, names nothing to check it by', '2026-10-08', 'last summer']);
  assert.equal(stands(w, 'Scan a spine').where, 'in part. Item e: not started, names nothing to check it by; item e1: live, criterion 1 passed', 'a checked piece is not the ask');
  assert.equal(stands(w, 'Sort by colour').where, 'closed without proof');
  assert.equal(stands(w, 'Ring a bell').where, 'not started; put off by the team');
  assert.equal(stands(w, 'Sing').where, 'not started; put off by the team, in the plan opera');
  assert.equal(stands(w, 'Dance').where, 'no item yet; not started');
  assert.equal(stands(w, 'Fly').where, 'not known: its item is not in the tracker');
  // a second run writes nothing
  const n = commits(w);
  assert.equal(run(w).changed, undefined);
  assert.equal(commits(w), n);
  const c = command(w, 'check').out;
  assert.match(c, /"Dance": its row names none of the owner's words behind it/);
  assert.match(c, /"Dance": it has no item yet\./);
  assert.match(c, /"Fly": ex-nowhere is not in the tracker/);
  assert.match(c, /"Sing": opera, which it is put off by, was not found/);
  assert.doesNotMatch(c, /(?:ex-c|ex-d|ex-e1) .*shipped/, 'shipped and among the asks: not asked for as a row of what the owner has');
  // the plan is there, and the state follows the item without a word to the Note
  fs.mkdirSync(path.join(w.root, '.delivery', 'initiatives', 'opera'), { recursive: true });
  assert.doesNotMatch(command(w, 'check').out, /"Sing"/);
  set(w, 'ex-a', mergedAt('2026-10-19T08:00:00Z'), 'merged');
  set(w, 'ex-h', mergedAt('2026-10-19T08:00:00Z'), 'merged');
  run(w);
  assert.deepEqual([stands(w, 'Lend to a friend').where.split('.')[0], stands(w, 'Lend to a friend').note], ['merged', 'nearly there']);
  assert.match(stands(w, 'Sing').where, /^merged; put off by the team, in the plan opera\. /, 'both are said');
});

test('product map: an ask leaves only with proof that it works, and a row taken out before is named', () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-a'), ask('Search by smell', 'ex-b')], [bare('ex-a'), bare('ex-b')]);
  run(w);
  assert.match(onMain(w), /^True as of 2026-10-20\. <!-- product-map --> <!-- asked: ex-a=dec-owner-000001, ex-b=dec-owner-000001 -->$/m);
  // the whole part goes, with its heading
  const whole = onMain(w);
  elsewhere(w, (t) => t.replace(/## You asked[\s\S]*?(?=## Later)/, ''));
  pull(w);
  for (let i = 0; i < 2; i++) {
    const c = command(w, 'check');
    assert.equal(c.code, 1);
    assert.match(c.out, /ex-a Item ex-a: its row was taken out .*no proof that it works: put it back/);
    assert.match(c.out, /ex-b Item ex-b: its row was taken out/);
    run(w);
  }
  assert.match(askedLine(briefing(w)), /^You asked, not working yet: 2\. Gone from the page with no proof: Item ex-a; Item ex-b\.$/);
  elsewhere(w, () => whole);
  pull(w);
  // closed, then live and closed: it stays; verified: it works, and is to be moved up
  w.mem.beads.get('ex-a').status = 'closed';
  run(w);
  assert.equal(stands(w, 'Lend to a friend').where, 'closed without proof');
  set(w, 'ex-a', deployedAt('2026-10-13T08:00:00Z'), 'deployed');
  run(w);
  assert.equal(stands(w, 'Lend to a friend').where, 'live but not seen working; closed, and not all of it proven. Item a: live, names nothing to check it by');
  assert.equal(command(w, 'check').code, 0);
  verify(w, 'ex-a');
  run(w);
  assert.match(stands(w, 'Lend to a friend').where, /^works/);
  assert.match(command(w, 'check').out, /"Lend to a friend": ex-a and every piece are proven: move the row up/);
  elsewhere(w, (t) => t.replace('| shelf | Old |', `${row('Lend to a friend', 'checked', '', '', 'ex-a')}\n| shelf | Old |`));
  pull(w);
  assert.match(command(w, 'check').out, /"Lend to a friend": ex-a is proven and stands in what the owner has: take it out/);
  elsewhere(w, (t) => t.split('\n').filter((l) => !(l.includes('Lend to a friend') && l.includes('| works'))).join('\n'));
  pull(w);
  run(w);
  assert.equal(command(w, 'check').code, 0);
  assert.match(onMain(w), /<!-- product-map --> <!-- asked: ex-b=dec-owner-000001 -->/);
  // the proof is lost after the row was moved up: the main row says so, and the ask is not brought back by itself
  unlabel(w, 'ex-a', 'verified');
  run(w);
  assert.equal(shows(w, 'Lend to a friend').state, 'live');
});

const dated = (root, id) => { const v = id === 'dec-delivery-lead-000001' ? owners(root, id) : ownerWords(root, id); if (id === 'dec-delivery-lead-000001') v.chain[1].ts = '2026-10-02T08:00:00Z'; return v; };
test('product map: an ask whose item is cut says under which decision, also where its rows are not', () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-a'), ask('Search by smell', 'ex-b'), ask('Search by smell twice', 'ex-b')], [storyBead({ id: 'ex-a' }), bare('ex-b')]);
  w.words = dated;
  const cut = E.main(['cut', 'ex-a', '--record', 'dec-delivery-lead-000001', '--reason', 'dropped'], { cwd: w.root, env: process.env, bd: w.bd, who: who(w), now: NOW, verifyRecord: owners });
  assert.equal(cut.code, 0, cut.out);
  run(w);
  assert.equal(stands(w, 'Lend to a friend').where, 'left out by you, on your word of 2026-10-02 (dec-delivery-lead-000001)');
  fs.rmSync(path.join(w.root, '.delivery', 'evidence'), { recursive: true, force: true });
  run(w);
  assert.equal(stands(w, 'Lend to a friend').where, 'left out by you, on your word of 2026-10-02 (dec-delivery-lead-000001)');
  let c = command(w, 'check').out;
  assert.doesNotMatch(c, /"Lend to a friend"/);
  assert.match(c, /"Search by smell twice": ex-b stands for another ask too/);
  // the owner took it back: it is not counted, and its row may go
  assert.match(askedLine(briefing(w)), /: 2\. Search by smell/);
  // the same item cut on words that are not the owner's is no ask left out
  w.words = ownerWords;
  run(w);
  assert.match(stands(w, 'Lend to a friend').where, /^started; cut, and not on your word/);
  c = command(w, 'check').out;
  assert.match(c, /"Lend to a friend": dec-delivery-lead-000001 is no word of the owner's that holds/);
  assert.match(askedLine(briefing(w)), /: 3\./);
});

test('product map: a part whose table is damaged stops the page, and the briefing says it could not be read', () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-a')], [bare('ex-a')]);
  elsewhere(w, (t) => t.replace('| Where it stands |', '| State |'));
  pull(w);
  const r = run(w);
  assert.deepEqual([r.ok, /has no column "where it stands"/.test(r.why)], [false, true], r.why);
  assert.equal(askedLine(briefing(w)), 'You asked, not working yet: the list could not be read.');
});

test('briefing: what you asked for and do not have is said each time, with its age and what changed', () => {
  const asks = [ask('**Lend** to a friend.', 'ex-a', '2026-08-31'), ask('Search by smell', 'ex-b'), ask('Count the shelves', 'ex-c', '2026-10-01'), ask('Print a label', 'ex-d', '2026-09-30')];
  const w = asksWorld(asks, [bare('ex-a'), bare('ex-b'), bare('ex-c', { status: 'deferred' }), bare('ex-d')]);
  run(w);
  const first = briefing(w);
  assert.equal(askedLine(first), 'You asked, not working yet: 4. The oldest: Lend to a friend (asked 50 days ago, as written, not started); Print a label (asked 20 days ago, as written, not started); Count the shelves (asked 19 days ago, as written, not started, put off by the team).');
  assert.equal(first.indexOf(askedLine(first)), 1, 'right after what shipped');
  const plan = (at) => DP.record(w.root, DP.facts(w.root, { bd: w.bd, team: w.team, now: at, verifyRecord: w.words, gh: () => '[]', places: [], live: [] }), { by: 'cos', now: at });
  const prev = plan('2026-10-19T08:00:00Z');
  assert.match(askedLine(briefing(w, prev)), /: 4\. .* None of them changed since the last briefing\.$/);
  // no limit drops it
  for (const limit of [1, 2]) assert.match(briefing(w, prev, limit)[0], /You asked, not working yet: 4\./);
  // and it never costs the line on what waits on the owner
  const full = briefing(w, prev, 3);
  assert.match(full[0], /You asked, not working yet: 4\. The oldest: Lend/);
  assert.match(full[1], /waiting on you/);
  assert.match(askedLine(briefing(w, prev, 4)), /: 4\./);
  set(w, 'ex-b', mergedAt('2026-10-20T08:00:00Z'), 'merged');
  verify(w, 'ex-d');
  assert.match(askedLine(briefing(w, prev)), /^You asked, not working yet: 3\. Lend.*Changed: Search by smell \(now merged\); Print a label \(works now\)\.$/);
  // moved up before the next briefing: said once all the same
  elsewhere(w, (t) => t.split('\n').filter((l) => !l.includes('Print a label')).join('\n'));
  pull(w);
  assert.match(askedLine(briefing(w, prev)), /: 3\. .*Changed: Print a label \(works now\); Search by smell \(now merged\)\.$/);
  // a row that went without proof is never said to work
  const odd = { ...prev, asks: { ...prev.asks, 'ex-gone': { state: 'not known', words: 'Fly', items: ['ex-gone'] } } };
  assert.match(askedLine(briefing(w, odd)), /: 4\. .*Gone from the page with no proof: Fly\. Changed: Print/);
  // a page without the part, and a plan row of such a project, are as before
  const none = world();
  assert.equal(askedLine(briefing(none)), undefined);
  const f = DP.facts(none.root, { bd: none.bd, team: none.team, now: NOW, gh: () => '[]', places: [], live: [] });
  assert.deepEqual([f.asks.page, f.asks.rows, f.asks.removed], [true, [], []]);
  assert.equal('asks' in DP.record(none.root, f, { by: 'cos', now: NOW }), false);
});

const planOf = (w, at) => DP.record(w.root, DP.facts(w.root, { bd: w.bd, team: w.team, now: at, verifyRecord: w.words, gh: () => '[]', places: [], live: [] }), { by: 'cos', now: at });
const drop = (w, words) => { elsewhere(w, (t) => t.split('\n').filter((l) => !l.includes(`| ${words} |`)).join('\n')); pull(w); };

test('product map: a row is judged with every piece it had, also after it is gone', () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-a, ex-p'), ask('Search by smell', 'ex-b, ex-q')], [bare('ex-a'), bare('ex-p'), bare('ex-b'), bare('ex-q')]);
  verify(w, 'ex-a'); verify(w, 'ex-b');
  run(w);
  assert.match(stands(w, 'Lend to a friend').where, /^in part\. Item a: live, criterion 1 passed; item p: /);
  assert.match(onMain(w), /<!-- asked: ex-a\+ex-p=dec-owner-000001, ex-b\+ex-q=dec-owner-000001 -->/);
  const prev = planOf(w, '2026-10-19T08:00:00Z');
  // one row deleted, one moved up without the piece that is not built
  drop(w, 'Lend to a friend');
  elsewhere(w, (t) => t.split('\n').filter((l) => !l.includes('| Search by smell |')).join('\n').replace('| shelf | Old |', `${row('Search by smell', 'checked', '', '', 'ex-b')}\n| shelf | Old |`));
  pull(w);
  for (let i = 0; i < 2; i++) {
    const c = command(w, 'check').out;
    assert.match(c, /ex-a Item ex-a: its row was taken out/);
    assert.match(c, /ex-b Item ex-b: its row was taken out/);
    assert.equal(askedLine(briefing(w, prev)), 'You asked, not working yet: 2. Gone from the page with no proof: Lend to a friend; Search by smell.');
    run(w);
  }
  // the pieces work too: both have left with their proof
  verify(w, 'ex-p'); verify(w, 'ex-q');
  assert.doesNotMatch(command(w, 'check').out, /taken out/);
  assert.match(askedLine(briefing(w, prev)), /: nothing\. Changed: Lend to a friend \(works now\); Search by smell \(works now\)\.$/);
  run(w);
  assert.doesNotMatch(onMain(w), /<!-- asked/);
});

test('product map: nothing works while a change of it waits to be installed', () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-a, ex-p'), ask('Search by smell', 'ex-b')], [bare('ex-a'), bare('ex-p'), bare('ex-b')]);
  verify(w, 'ex-a'); verify(w, 'ex-p'); verify(w, 'ex-b');
  run(w);
  assert.match(stands(w, 'Lend to a friend').where, /^works/);
  // a piece merged beside a verified ask, and an ask merged again after its check
  unlabel(w, 'ex-p', 'deployed', 'verified');
  set(w, 'ex-p', mergedAt('2026-10-18T08:00:00Z'));
  set(w, 'ex-b', mergedAt('2026-10-18T08:00:00Z'));
  run(w);
  for (const x of ['Lend to a friend', 'Search by smell']) assert.equal(stands(w, x).where.split('.')[0], x === 'Lend to a friend' ? 'in part, and a change waits to be installed' : 'live, and a change waits to be installed');
  drop(w, 'Search by smell');
  assert.match(command(w, 'check').out, /ex-b Item ex-b: its row was taken out/);
  verify(w, 'ex-p', '2026-10-19');
  run(w);
  assert.match(stands(w, 'Lend to a friend').where, /^works/);
});

test('product map: what is written as the day of an ask is never lost, and only a real day counts', () => {
  const written = ['2026-08-31 (on the call)', '31 August 2026', 'before 2026-09-01', 'since May 2026', '2026-09', '2026-10-30', '2027-01-01', '2026-02-30'];
  const w = asksWorld([...written.map((x, i) => ask(`Wish ${i}`, `ex-${i}`, x)), ask('Plain', 'ex-ok', '2026-08-31'), ask('Same day', 'ex-same', '2026-10-08'), ask('Dance', null, 'last May')], [...written.map((x, i) => bare(`ex-${i}`)), bare('ex-ok'), bare('ex-same')]);
  for (const x of written) assert.ok(command(w, 'check').out.includes(`Asked says "${x}"`), x);
  run(w);
  run(w);
  written.forEach((x, i) => assert.deepEqual([stands(w, `Wish ${i}`).asked, stands(w, `Wish ${i}`).note], ['2026-10-08', x]));
  assert.equal(stands(w, 'Plain').asked, '2026-08-31 (as written)');
  assert.deepEqual([stands(w, 'Same day').asked, stands(w, 'Same day').note], ['2026-10-08', '']);
  assert.equal(stands(w, 'Dance').asked, 'last May', 'with no item to take a day from, it stays');
  // still named, until a day is written or it is settled
  let c = command(w, 'check').out;
  assert.match(c, /"Wish 0": what stood under Asked is in the Note/);
  assert.doesNotMatch(c, /"(?:Plain|Same day)": .*day/);
  assert.equal(command(w, 'settle', 'ex-0').code, 0);
  elsewhere(w, (t) => t.replace('| 2026-10-08 | 31 August 2026 |', '| 2026-08-31 | 31 August 2026 |'));
  pull(w);
  run(w);
  c = command(w, 'check').out;
  assert.doesNotMatch(c, /"Wish [01]"/);
  assert.match(c, /"Wish 2"/);
  assert.equal(stands(w, 'Wish 1').asked, '2026-08-31 (as written)');
});

test('product map: the part is read under any heading that says the same, and check asks for the exact one', () => {
  const heads = ['## You asked — not working yet', '## You asked, not working yet:', '## You asked, not working yet (3)', '## **You asked, not working yet**', '# You asked, not working yet', '### YOU ASKED, NOT WORKING YET', '**You asked, not working yet**', '## You asked for, but not yet working', '## Wishes'];
  for (const h of heads) {
    const w = asksWorld([ask('Lend to a friend', 'ex-a')], [bare('ex-a')]);
    elsewhere(w, (t) => t.replace('## You asked, not working yet', () => h));
    pull(w);
    assert.equal(run(w).ok, true, h);
    assert.equal(stands(w, 'Lend to a friend').where, 'not started', h);
    assert.ok(command(w, 'check').out.includes(`stands under "${h}": make it exactly "## You asked, not working yet"`), h);
    assert.match(askedLine(briefing(w)), /: 1\. Lend to a friend/, h);
  }
  // a heading about something else is none
  const w = asksWorld([], [bare('ex-a')]);
  elsewhere(w, (t) => t.replace(/## You asked, not working yet[\s\S]*?(?=## Later)/, '## You asked, and it works\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n'));
  pull(w);
  assert.equal(run(w).ok, true);
  assert.equal(askedLine(briefing(w)), undefined);
});

test('product map: every row under the heading is read, also after an empty line and in a second table', () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-a'), '', ask('Search by smell', 'ex-b'), '', 'Some words.', '', '| What you asked for | Asked | Where it stands | Note |', '|---|---|---|---|', '| Ring a bell |  |  |  | <!-- items: ex-c -->'], [bare('ex-a'), bare('ex-b'), bare('ex-c')]);
  assert.equal(run(w).ok, true);
  assert.equal(stands(w, 'Search by smell').where, 'not started');
  assert.match(onMain(w), /\| Ring a bell \| 2026-10-08 \| not started \|/);
  assert.match(askedLine(briefing(w)), /: 3\./);
  const c = command(w, 'check').out;
  assert.equal(c.match(/goes on with the table after an empty line/g).length, 1);
});

test('product map: a cut taken back leaves nothing of itself on the ask', () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-a')], [storyBead({ id: 'ex-a', status: 'open' })]);
  w.mem.beads.get('ex-a').started_at = undefined;
  w.words = dated;
  assert.equal(E.main(['cut', 'ex-a', '--record', 'dec-delivery-lead-000001', '--reason', 'dropped'], { cwd: w.root, env: process.env, bd: w.bd, who: who(w), now: NOW, verifyRecord: owners }).code, 0);
  run(w);
  assert.equal(stands(w, 'Lend to a friend').where, 'left out by you, on your word of 2026-10-02 (dec-delivery-lead-000001)');
  unlabel(w, 'ex-a', 'cut');
  run(w);
  assert.equal(stands(w, 'Lend to a friend').where, 'not started');
  assert.doesNotMatch(onMain(w), /dec-delivery-lead-000001/);
});

test('briefing: an ask that is gone from the page and from the tool\'s own list is still named, also the day after', () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-a'), ask('Search by smell', 'ex-b')], [bare('ex-a'), bare('ex-b')]);
  run(w);
  const first = planOf(w, '2026-10-19T08:00:00Z');
  drop(w, 'Lend to a friend');
  elsewhere(w, (t) => t.replace('asked: ex-a=dec-owner-000001, ex-b', 'asked: ex-b'));
  pull(w);
  assert.match(askedLine(briefing(w, first)), /: 2\. Search by smell \(.*\)\. Gone from the page with no proof: Lend to a friend\./);
  const second = planOf(w, NOW);
  assert.match(askedLine(briefing(w, second, undefined, '2026-10-21T08:00:00Z')), /Gone from the page with no proof: Lend to a friend\./);
  // the same ask under another item is not gone
  elsewhere(w, (t) => t.replace('Search by smell |', 'Lend to a friend |'));
  pull(w);
  assert.doesNotMatch(askedLine(briefing(w, first)), /Lend to a friend\.|: Lend to a friend;/);
  // the whole page: said, and still said the day after
  fs.rmSync(path.join(w.root, PAGE)); git(w.root, 'commit', '-q', '-am', 'gone'); git(w.root, 'push', '-q');
  const said = 'You asked, not working yet: the page that says it is gone; it held 2 at the last briefing.';
  assert.equal(askedLine(briefing(w, first)), said);
  const third = planOf(w, '2026-10-21T08:00:00Z');
  assert.equal(askedLine(briefing(w, third, undefined, '2026-10-22T08:00:00Z')), said);
  // no page ever: nothing to say
  assert.equal(askedLine(briefing(w)), undefined);
});

test('briefing: a damaged plan row never takes the briefing with it', () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-a')], [bare('ex-a')]);
  run(w);
  for (const asks of ['x', 7, [], { 'ex-a': null }, { 'ex-a': 'y' }, { 'ex-a': { state: 1 } }, { 'ex-a': { state: 'started', words: 'Lend', items: [null] } }]) {
    const l = askedLine(briefing(w, { at: '2026-10-19T08:00:00Z', states: {}, asks }));
    assert.match(l, /: 1\. Lend to a friend .*cannot be told: its record is damaged\.$/, JSON.stringify(asks));
    assert.doesNotMatch(l, /None of them changed|Changed:/);
  }
  fs.mkdirSync(path.join(w.root, '.delivery', 'plans'), { recursive: true });
  fs.writeFileSync(path.join(w.root, '.delivery', 'plans', '2026-10-19.ndjson'), '{"type":"plan","at":"2026-10-19T08:00:00Z","asks":"x"}\n');
  assert.deepEqual(Object.keys(planOf(w, NOW).asks), ['ex-a']);
});

test('product map: a piece taken out of a row that stays is named, and leaves only proven or cut on the owner\'s record', () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-a, ex-p, ex-q')], [bare('ex-a'), bare('ex-p'), bare('ex-q')]);
  verify(w, 'ex-a');
  run(w);
  elsewhere(w, (t) => t.replace('items: ex-a, ex-p, ex-q', 'items: ex-a'));
  pull(w);
  const c = () => command(w, 'check').out;
  for (let i = 0; i < 2; i++) {
    assert.match(c(), /"Lend to a friend": ex-p was taken out of its row and is not proven: put it back; it leaves only with its own proof/);
    assert.match(c(), /ex-q was taken out of its row/);
    assert.match(askedLine(briefing(w)), /: 1\. Lend to a friend/);
    run(w);
    assert.match(stands(w, 'Lend to a friend').where, /^in part\. Item a: live, criterion 1 passed; item p: /);
  }
  // nobody settles a piece away
  const no = command(w, 'settle', 'ex-q');
  assert.deepEqual([no.code, /leaves it only with its own proof or cut on the owner's record/.test(no.out)], [1, true], no.out);
  assert.match(c(), /ex-q was taken out/);
  // the label alone is no reason; the owner's record is
  set(w, 'ex-p', {}, 'cut');
  assert.match(c(), /ex-p was taken out/);
  const cut = E.main(['cut', 'ex-p', '--record', 'dec-owner-000002', '--reason', 'dropped'], { cwd: w.root, env: process.env, bd: w.bd, who: who(w), now: NOW, verifyRecord: w.words });
  assert.equal(cut.code, 0, cut.out);
  assert.doesNotMatch(c(), /ex-p was taken out/);
  verify(w, 'ex-q');
  assert.doesNotMatch(c(), /was taken out/);
  run(w);
  assert.match(stands(w, 'Lend to a friend').where, /^works/);
  // the cut taken back counts again
  unlabel(w, 'ex-p', 'cut');
  run(w);
  assert.match(stands(w, 'Lend to a friend').where, /^in part/);
});

test('product map: settle puts right one mistake alone: an ask that no words of the owner\'s were behind', () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-a, ex-p; src=dec-owner-000002'), ask('Search by smell', 'ex-c'), ask('Never asked', 'ex-n; src='), ask('A teammate', 'ex-t; src=dec-owner-000009'), ask('From an issue', 'ex-i; src=issue-4; read=2026-10-12')], ['a', 'b', 'c', 'n', 't', 'i', 'p'].map((x) => bare(`ex-${x}`)));
  run(w);
  const prev = planOf(w, '2026-10-19T08:00:00Z');
  const refused = (...argv) => { const r = command(w, 'settle', ...argv); assert.notEqual(r.code, 0, r.out); return r.out; };
  // an ask with words behind it stays; one with none goes
  for (const x of ['Lend to a friend', 'Search by smell', 'Never asked', 'A teammate', 'From an issue']) drop(w, x);
  assert.match(command(w, 'check').out, /ex-a Item ex-a: its row was taken out .*it leaves only with its proof, or on the owner's own record about it/);
  assert.match(refused('ex-a'), /ex-a rests on dec-owner-000002: it leaves only with proof/);
  refused('ex-c');
  refused('ex-i');
  assert.equal(cli.main(['settle', 'ex-n'], { bd: w.bd, who: who(w), now: NOW, verifyRecord: w.words }).code, 1, 'the Product Manager\'s alone');
  assert.equal(command(w, 'settle', 'ex-n').code, 0);
  assert.equal(command(w, 'settle', 'ex-t').code, 0);
  assert.match(command(w, 'check').out, /ex-c Item ex-c: its row was taken out/);
  assert.match(askedLine(briefing(w, prev)), /Never asked \(taken off the list by the Product Manager\)/);
});

test('product map: an ask\'s source typed into another row settles nothing', () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-b; src=dec-owner-000002'), ask('Search by smell', 'ex-c; src=dec-owner-000003')], [bare('ex-b'), bare('ex-c')]);
  run(w);
  drop(w, 'Lend to a friend');
  elsewhere(w, (t) => t.replace('ex-c; src=dec-owner-000003;', 'ex-c; src=dec-owner-000003+dec-owner-000002;'));
  pull(w);
  assert.match(onMain(w), /items: ex-c; src=dec-owner-000003\+dec-owner-000002;/);
  for (const argv of [['ex-b', '--row', 'ex-c'], ['ex-b']]) {
    assert.notEqual(command(w, 'settle', ...argv).code, 0, argv.join(' '));
    run(w);
    assert.match(command(w, 'check').out, /ex-b Item ex-b: its row was taken out/);
    assert.match(askedLine(briefing(w)), /: 2\. .*Gone from the page with no proof: Item ex-b\./);
  }
});

test('product map: settling a row of what the owner has does not settle the ask of the same item', () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-a, ex-p')], [bare('ex-a'), bare('ex-p')], row('Lend', 'merged', '', '', 'ex-a', 'only by hand'));
  set(w, 'ex-a', mergedAt('2026-10-12T08:00:00Z'), 'merged');
  run(w);
  drop(w, 'Lend to a friend');
  set(w, 'ex-a', deployedAt('2026-10-13T08:00:00Z'), 'deployed');
  run(w);
  assert.match(command(w, 'check').out, /"Lend": its state changed beside the Note/);
  command(w, 'settle', 'ex-a');
  const c = command(w, 'check').out;
  assert.doesNotMatch(c, /beside the Note/);
  assert.match(c, /ex-a Item ex-a: its row was taken out/);
  assert.match(command(w, 'settle', 'ex-a').out, /it leaves only with proof/);
});

// ---- the Product Manager's standard for the part ----

test('product map: a row names the owner\'s words behind it, and check says which do not hold', () => {
  const rows = [ask('None', 'ex-a; src='), ask('Mine', 'ex-b; src=dec-owner-000002'), ask('Not there', 'ex-c; src=dec-owner-000077'), ask('A teammate', 'ex-d; src=dec-owner-000009'), ask('Opened', 'ex-e; src=issue-21; read=2026-10-19', '2026-08-08'), ask('Unread', 'ex-h; src=issue-22'), ask('To come', 'ex-i; src=issue-23; read=2027-01-01'), ask('A plan', 'ex-f; src=opera'), ask('Both', 'ex-g; src=dec-owner-000003+dec-owner-000002')];
  const w = asksWorld(rows, 'abcdefghi'.split('').map((x) => bare(`ex-${x}`)));
  run(w);
  const c = command(w, 'check').out;
  assert.match(c, /"None": its row names none of the owner's words behind it: .*with none it is no ask, and belongs under what is planned/);
  assert.match(c, /"Not there": its source dec-owner-000077 does not hold \(.*not found/);
  assert.match(c, /"A teammate": its source dec-owner-000009 does not hold \(.*rests on a teammate message/);
  assert.match(c, /"A plan": its source opera does not hold/);
  assert.match(c, /"Opened": its source issue-21 is as written: somebody read it on 2026-10-19/);
  for (const [x, n] of [['Unread', 22], ['To come', 23]]) assert.match(c, new RegExp(`"${x}": nobody has said that they read issue-${n}: look that it exists and was opened from the owner's account`));
  assert.match(askedLine(briefing(w)), /: 9\./, 'they stand and are counted');
  assert.doesNotMatch(c, /"(?:Mine|Both)"/);
  // the day of the words is the day of the ask, the earliest of them, and needs no "as written"
  assert.deepEqual(['Mine', 'Both', 'Opened', 'None'].map((x) => stands(w, x).asked), ['2026-09-01', '2026-09-01', '2026-08-08 (as written)', '2026-10-08']);
});

test('product map: a source in records that cannot be read is said to be not checked, never found', () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-a; src=dec-chief-of-staff-000004')], [bare('ex-a')]);
  w.words = undefined;
  // the project is served by another one, whose folder is not on this machine
  const file = path.join(w.root, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(file, 'utf8'));
  Object.assign(team.roles.find((r) => r.id === 'chief-of-staff'), { retired: true, served_by: path.join(os.tmpdir(), 'no-such-home') });
  fs.writeFileSync(file, JSON.stringify(team));
  git(w.root, 'commit', '-q', '-am', 'served'); git(w.root, 'push', '-q');
  const c = command(w, 'check').out;
  assert.match(c, /"Lend to a friend": dec-chief-of-staff-000004 was not checked: .*could not be read/);
  assert.doesNotMatch(c, /does not hold/);
});

test('product map: an ask with no item says so with its day, is counted, and stays the same ask when it gets one', () => {
  const w = asksWorld([ask('Hand it over', '; src=issue-21; later=issue-21; read=2026-10-19', '2026-08-08'), ask('Take it along', '; src=dec-owner-000002; later=dec-owner-000003'), ask('Lend to a friend', 'ex-a'), ask('Search by smell', 'ex-b')], [bare('ex-a'), bare('ex-b'), bare('ex-c')]);
  run(w);
  assert.deepEqual([stands(w, 'Hand it over').where, stands(w, 'Hand it over').asked], ['no item yet; not started; put off in the ask itself (issue 21, as written)', '2026-08-08 (as written)']);
  assert.deepEqual([stands(w, 'Take it along').where, stands(w, 'Take it along').asked], ['no item yet; not started; put off by you, on your word of 2026-09-05 (dec-owner-000003)', '2026-09-01']);
  assert.equal(run(w).changed, undefined, 'a second run writes nothing');
  assert.equal(command(w, 'check').code, 0, 'no item yet is said, and is nothing to settle');
  assert.match(command(w, 'check').out, /"Take it along": it has no item yet\./);
  assert.match(askedLine(briefing(w)), /: 4\. The oldest: Hand it over \(asked 73 days ago, as written, no item yet, not started, put off in the ask itself\); Take it along \(asked 49 days ago, no item yet, not started, put off by you\); Lend/);
  const prev = planOf(w, '2026-10-19T08:00:00Z');
  // worded otherwise and given its item: the same ask, neither gone nor new
  elsewhere(w, (t) => t.replace('Take it along', 'Take it with me').replace('items: ; src=dec-owner-000002', 'items: ex-c; src=dec-owner-000002'));
  pull(w);
  assert.doesNotMatch(command(w, 'check').out, /taken out/);
  assert.match(askedLine(briefing(w, prev)), /: 4\. .*Changed: Take it with me \(now not started, put off by you\)\.$/);
  run(w);
  assert.doesNotMatch(command(w, 'check').out, /taken out/);
  // taken out with no item: named, counted, and settled by its mark
  drop(w, 'Hand it over');
  const mark = /(ask-[0-9a-f]{8}) an ask that had no item: its row was taken out/.exec(command(w, 'check').out);
  assert.ok(mark);
  assert.match(askedLine(briefing(w, prev)), /: 4\. .*Gone from the page with no proof: Hand it over\./);
  assert.equal(command(w, 'settle', mark[1]).code, 1);
});

test('product map: put off says by whom', () => {
  const w = asksWorld([ask('One', 'ex-a'), ask('Two', 'ex-b; later=dec-owner-000002'), ask('Three', 'ex-c; later=dec-owner-000009'), ask('Four', 'ex-d; later=issue-7; read=2026-10-19')], [bare('ex-a', { status: 'deferred' }), bare('ex-b', { status: 'deferred' }), bare('ex-c', { status: 'deferred' }), bare('ex-d')]);
  run(w);
  assert.deepEqual(['One', 'Two', 'Three', 'Four'].map((x) => stands(w, x).where), ['not started; put off by the team', 'not started; put off by you, on your word of 2026-09-01 (dec-owner-000002)', 'not started; put off by the team (dec-owner-000009 is no word of yours that holds)', 'not started; put off in issue 7, as written']);
  assert.match(command(w, 'check').out, /"Three": dec-owner-000009 is no word of the owner's that holds/);
});

test('product map: a row stands as a whole, with what is proven on which item and what is not', () => {
  const w = asksWorld([ask('Guides', 'ex-a, ex-a.1, ex-a.2'), ask('Comes back', 'ex-b, ex-b.1'), ask('One front', 'ex-c')], [bare('ex-a', { status: 'deferred' }), bare('ex-a.1'), bare('ex-a.2', { status: 'deferred' }), bare('ex-b'), bare('ex-b.1'), bare('ex-c', { status: 'closed' }), bare('ex-c.1'), bare('ex-c.2', { status: 'closed', parent: 'ex-c' }), bare('ex-c.3'), bare('ex-c.1.9')]);
  live(w, 'ex-a', '2026-10-15', ['one', 'two', 'three']); unlabel(w, 'ex-a', 'merged', 'deployed');
  pass(w, 'ex-a', 1); pass(w, 'ex-a', 3, { command: 'node --test guide.js' });
  live(w, 'ex-a.1'); pass(w, 'ex-a.1', 1, { command: 'cd x && node scripts/testing/run-tests.js guide' });
  set(w, 'ex-b', { criteria: ['one', 'two'] });
  live(w, 'ex-b.1'); pass(w, 'ex-b.1', 1);
  live(w, 'ex-c.1', '2026-10-15', ['one', 'two']); pass(w, 'ex-c.1', 2);
  verify(w, 'ex-c.2');
  run(w);
  assert.equal(stands(w, 'Guides').where, 'in part; put off by the team. Item a: live, criterion 1 passed, criterion 3 passed only in a test run, criterion 2 has no pass; item a.1: live, criterion 1 passed only in a test run; item a.2: put off by the team, names nothing to check it by');
  assert.equal(stands(w, 'Comes back').where, 'in part. Item b: started, none of its 2 criteria has a pass; item b.1: live, criterion 1 passed');
  assert.equal(stands(w, 'One front').where, 'in part; closed, and not all of it proven. Item c: names nothing to check it by, under it c.3 not started; item c.1: live, criterion 2 passed, criterion 1 has no pass, under it c.1.9 not started; item c.2: live, closed, criterion 1 passed');
  assert.match(askedLine(briefing(w)), /Guides \(asked 12 days ago, in part, put off by the team\)/, 'the briefing leaves the reason to the page');
});

test('product map: an ask leaves only on passes that show what a customer sees, by another than its builder', () => {
  const cases = { seen: {}, mixed: { command: 'shop status; out=$(npm test 2>&1); echo "$out"' }, piped: { command: 'cd x; node --test a.js > o; cat o | grep ok' }, tests: { command: 'npm test' }, builder: { by: 'builder' }, untold: { command: '' }, lost: { capture: false }, version: { sha: 'bbbbbbb' } };
  const ids = Object.keys(cases).map((k) => `ex-${k}`);
  const w = asksWorld([...ids, 'ex-waived', 'ex-none', 'ex-mark'].map((id) => ask(id, id)), [...ids, 'ex-waived', 'ex-none', 'ex-mark'].map((id) => bare(id)));
  for (const [k, over] of Object.entries(cases)) { live(w, `ex-${k}`); pass(w, `ex-${k}`, 1, over); set(w, `ex-${k}`, {}, 'verified'); }
  live(w, 'ex-waived');
  set(w, 'ex-none', deployedAt('2026-10-15T07:00:00Z'), 'deployed', 'verified');
  // every check passed, and nobody has marked the item as verified yet
  live(w, 'ex-mark'); pass(w, 'ex-mark', 1);
  w.mem.beads.get('ex-builder').metadata.author_actor = 'dev@pc/builder';
  w.mem.beads.get('ex-builder').assignee = 'dev@pc/builder';
  run(w);
  const where = (k) => stands(w, `ex-${k}`).where;
  assert.match(where('seen'), /^works, seen on 2026-10-15$/);
  assert.match(where('mark'), /^works/);
  assert.match(where('tests'), /^live but not seen working\. Item tests: live, criterion 1 passed only in a test run$/);
  assert.match(where('piped'), /passed only in a test run$/);
  assert.match(where('mixed'), /nothing tells whether it looked at the product$/);
  assert.match(where('untold'), /^live but not seen working\. .*criterion 1 passed, and nothing tells whether it looked at the product$/);
  assert.match(where('lost'), /nothing tells whether it looked at the product$/);
  for (const k of ['builder', 'version']) assert.match(where(k), /^live but not seen working\. .*criterion 1 passed, but not so that it counts$/, k);
  assert.match(where('none'), /^live but not seen working\. .*names nothing to check it by$/);
  const c = command(w, 'check').out;
  assert.match(c, /"ex-seen": .*every piece are proven: move the row up .*switched on, which no record says/);
  assert.match(c, /of ex-untold, ev-ex-untold-1 has an output that does not begin with its command/);
  assert.match(c, /of ex-mixed, ev-ex-mixed-1 ran tests and something else, and nothing tells whether it looked at the product/);
  assert.match(c, /of ex-lost, ev-ex-lost-1 has no output on record/);
  assert.match(c, /what the passes of ex-builder lack to count: criterion 1: .*recorded by the author|ex-builder.*not a reality check/);
  assert.equal(c.match(/move the row up/g).length, 2);
});

test('product map: a look needs the planned command and its kept output, a test run is told by either', () => {
  const RC = require('./reality-check.js');
  const w = asksWorld(['ex-a', 'ex-b', 'ex-c'].map((id) => ask(id, id)), ['ex-a', 'ex-b', 'ex-c'].map((id) => bare(id)));
  const plan = (id, steps, over = {}) => {
    live(w, id);
    const group = { criterion: 1, criterion_hash: G.criterionHash(G.storyFromBead(w.mem.beads.get(id)).criteria[0]), steps };
    fs.mkdirSync(path.join(w.root, '.delivery', 'reality-checks'), { recursive: true });
    fs.writeFileSync(path.join(w.root, '.delivery', 'reality-checks', `${id}.json`), JSON.stringify({ criteria: [group] }));
    pass(w, id, 1, { command: '', ...over, more: { step_hash: RC.stepHash(group) } });
  };
  plan('ex-a', [{ n: 1, action: 'look', command: 'shop show' }], { command: 'shop show' });
  plan('ex-b', [{ n: 1, action: 'run', command: 'node --test shop.js' }]);
  plan('ex-c', [{ n: 1, action: 'run', command: 'node --test shop.js' }, { n: 2, action: 'look', command: 'shop show' }]);
  run(w);
  assert.match(stands(w, 'ex-a').where, /^works/);
  pass(w, 'ex-a', 1, { command: 'shop show other', more: { step_hash: RC.stepHash(JSON.parse(fs.readFileSync(path.join(w.root, '.delivery', 'reality-checks', 'ex-a.json'), 'utf8')).criteria[0]) } });
  run(w);
  assert.match(stands(w, 'ex-a').where, /nothing tells whether it looked at the product$/, 'the output is of another command');
  assert.match(stands(w, 'ex-b').where, /passed only in a test run$/);
  assert.match(stands(w, 'ex-c').where, /nothing tells whether it looked at the product$/, 'a test run beside a look: which of them showed it is not said');
});

test('product map: an ask that works does not fall back on a machine without its proof', () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-a')], [bare('ex-a')]);
  verify(w, 'ex-a');
  run(w);
  const before = onMain(w);
  fs.rmSync(path.join(w.root, '.delivery', 'evidence'), { recursive: true });
  run(w);
  assert.equal(onMain(w), before);
  set(w, 'ex-a', { deployed_sha: 'ccccccc', deployed_at: '2026-10-19T08:00:00Z' });
  run(w);
  assert.match(stands(w, 'Lend to a friend').where, /^live but not seen working\. .*its proof is not on this machine$/);
});

test('product map: the owner\'s own word takes an ask back, and nobody else\'s does', () => {
  const w = asksWorld([ask('One', 'ex-a; dropped=dec-owner-000002'), ask('Two', 'ex-b; dropped=dec-owner-000002'), ask('Three', 'ex-c; dropped=dec-owner-000009')], [bare('ex-a'), bare('ex-b'), bare('ex-c')]);
  run(w);
  for (const x of ['One', 'Two']) assert.equal(stands(w, x).where, 'left out by you, on your word of 2026-09-01 (dec-owner-000002)');
  assert.equal(stands(w, 'Three').where, 'not started');
  assert.match(command(w, 'check').out, /"Three": dec-owner-000009 does not take it back/);
  assert.match(askedLine(briefing(w)), /: 1\. Three/);
  const prev = planOf(w, '2026-10-19T08:00:00Z');
  drop(w, 'One'); drop(w, 'Two');
  assert.doesNotMatch(command(w, 'check').out, /taken out/);
  assert.match(askedLine(briefing(w, prev)), /: 1\. Three .*None of them changed/);
});

test('product map: nothing stands both among the asks and under what is planned', () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-a, ex-p'), ask('Search by smell', '; src=dec-owner-000002'), ask('Count', 'ex-c')], [bare('ex-a'), bare('ex-p'), bare('ex-c')]);
  elsewhere(w, (t) => `${t}\n## What is planned\n\n| Area | Feature | Where it stands |\n|---|---|---|\n| shelf | Lending | next | <!-- items: ex-p -->\n| shelf | **Search** by smell. | planned |\n| shelf | Dance | planned | <!-- items: ex-z -->\n`);
  pull(w);
  const c = command(w, 'check').out;
  assert.match(c, /"Lend to a friend": it stands under what is planned too \(line \d+\): leave it in one of the two/);
  assert.match(c, /"Search by smell": it stands under what is planned too/);
  assert.doesNotMatch(c, /"Count": it stands/);
});

test('product map: an item labelled as an ask with no row is named, and the label stands on the ask\'s own item', () => {
  const labels = ['owner-ask'];
  const w = asksWorld([ask('Lend to a friend', 'ex-a, ex-p')], [bare('ex-a', { labels }), bare('ex-p', { labels }), bare('ex-q', { labels }), bare('ex-o', { labels: ['owner'] }), bare('ex-up', { labels })], row('Up', 'checked', '', '', 'ex-up'));
  verify(w, 'ex-up');
  run(w);
  const c = command(w, 'check').out;
  assert.match(c, /ex-q Item ex-q: it carries the label owner-ask and no row of "You asked, not working yet" names it first/);
  assert.match(c, /"Lend to a friend": ex-p is a piece of it and carries the label owner-ask/);
  assert.doesNotMatch(c, /ex-o|ex-up|ex-a /);
  assert.match(c, /an ask that never got an item or a row cannot be found by this check/);
  // a page without the part: said where an item is labelled, and nothing at all where none is
  const v = world({ beads: [bare('ex-q', { labels })] });
  run(v);
  assert.match(command(v, 'check').out, /ex-q Item ex-q: it carries the label owner-ask/);
  v.mem.beads.get('ex-q').labels = [];
  assert.doesNotMatch(command(v, 'check').out, /asked|owner-ask/);
});

test('product map: a pass on a place that is described otherwise since is said to be that, also on a piece the row does not name', () => {
  const w = asksWorld([ask('One front', 'ex-c')], [bare('ex-c', { status: 'closed' }), bare('ex-c.1', { metadata: { initiative: 'vault', surface: 'S1' } })]);
  const [s1] = JSON.parse(fs.readFileSync(path.join(w.root, '.delivery', 'initiatives', 'vault', 'surface.json'), 'utf8')).surfaces;
  live(w, 'ex-c.1');
  const add = (tuple, at) => { const b = w.mem.beads.get('ex-c.1'); b.metadata.evidence_head = G.appendEvidence(w.root, 'ex-c.1', { type: 'row', criterion: 1, criterion_hash: G.criterionHash(G.storyFromBead(b).criteria[0]), result: 'pass', sha: 'abcdef1', surface: 'S1', tuple, by: 'reality-checker', actor: 'dev@pc/reality-checker', at, arm: 'main', via: 'reality-check' }).head; };
  add({ host: s1.host, app: 'the shop as it was', mode: s1.mode, install_artifact: s1.install_artifact }, '2026-10-15T08:00:00Z');
  run(w);
  assert.match(stands(w, 'One front').where, /^in part; closed, and not all of it proven\. .*item c\.1: live, criterion 1 passed, but where it was checked is described otherwise since, so that it no longer counts$/);
  assert.match(command(w, 'check').out, /what the passes of ex-c\.1 lack to count: criterion 1 passed on S1 as surface\.json described it then/);
});

// ---- what the second review and the Product Manager's second look found ----

const world1 = (items, rows) => asksWorld(rows, items);

test('product map: a change waits only when the installed version lacks it, for a row of either part', () => {
  const ids = ['ex-in', 'ex-out', 'ex-title', 'ex-lost'];
  const w = world1(ids.map((id) => bare(id)), ids.map((id) => ask(id, id)));
  elsewhere(w, (t) => t.replace('| shelf | Old |', () => `${ids.map((id) => row(`Has ${id}`, 'planned', '', '', id)).join('\n')}\n| shelf | Old |`));
  pull(w);
  for (const id of ids) { live(w, id, '2026-10-12'); pass(w, id, 1, { day: '2026-10-12' }); set(w, id, { merged_at: '2026-10-18T08:00:00Z' }); }
  set(w, 'ex-in', { merged_sha: RELEASE.has });
  // no commit on record: the clone's one change with the pull request in its title
  set(w, 'ex-title', { merged_sha: undefined, merged_pr: '6' });
  set(w, 'ex-lost', { merged_sha: 'fffffff' });
  run(w);
  const both = (id) => [shows(w, `Has ${id}`).proof, stands(w, id).where];
  for (const id of ['ex-in', 'ex-title']) {
    assert.doesNotMatch(both(id).join(' '), /waits|cannot tell/, id);
    assert.match(both(id)[1], /^live but not seen working\. .*its last change came after what its passes checked$/, 'and its passes are of the version before');
  }
  assert.match(both('ex-out')[0], /; a change waits to be installed$/);
  assert.match(both('ex-out')[1], /^live, and a change waits to be installed\./);
  assert.match(both('ex-lost')[0], /; this machine cannot tell whether the installed version holds the change$/);
  assert.match(both('ex-lost')[1], /^live, and this machine cannot tell whether the installed version holds the change\./);
  const before = onMain(w);
  assert.equal(run(w).changed, undefined);
  assert.equal(onMain(w), before);
});

test('product map: an item with work under it is never not started', () => {
  const w = world1([bare('ex-a', { started_at: '2026-10-09T08:00:00Z' }), bare('ex-a.10'), bare('ex-a.10.1'), bare('ex-a.10.1.2'), bare('ex-a.10.1.3', { parent: 'ex-a.10.1' }), bare('ex-b'), bare('ex-b.1'), bare('ex-b.1.1', { started_at: '2026-10-09T08:00:00Z' })], [ask('Comes back', 'ex-a, ex-a.10'), ask('Counts', 'ex-b')]);
  marked(w, 'ex-a.10.1', 'merged', 'deployed'); verify(w, 'ex-a.10.1.2'); marked(w, 'ex-a.10.1.3', 'merged');
  run(w);
  assert.equal(stands(w, 'Comes back').where, 'in part. Item a: started, names nothing to check it by; item a.10: started, names nothing to check it by, under it a.10.1.2 marked verified, a.10.1 live, a.10.1.3 merged');
  assert.equal(stands(w, 'Counts').where, 'started. Item b: started, names nothing to check it by, under it b.1 and b.1.1 started');
});

test('product map: reading a file is no look at the product, reading what it printed is', () => {
  const w = world1(['ex-f', 'ex-p', 'ex-g'].map((id) => bare(id)), ['ex-f', 'ex-p', 'ex-g'].map((id) => ask(id, id)));
  const how = { 'ex-f': 'grep -c lend roles/shop.md; cat team.json', 'ex-p': 'out=$(shop show); echo "$out" | grep lend', 'ex-g': 'git show HEAD:README.md | grep lend' };
  for (const id in how) { live(w, id); pass(w, id, 1, { command: how[id] }); }
  run(w);
  assert.match(stands(w, 'ex-p').where, /^works/);
  for (const id of ['ex-f', 'ex-g']) assert.match(stands(w, id).where, /^live but not seen working\. .*criterion 1 passed only by reading a file$/);
  const c = command(w, 'check');
  assert.equal(c.code, 1);
  assert.match(c.out, /"ex-f": criterion 1 of ex-f passed only by reading a file, which is no look at the product/);
});

test('product map: passes recorded by hand do not make an ask work', () => {
  const w = world1([storyBead({ id: 'ex-a', created_at: '2026-10-08T08:00:00Z' })], [ask('Lend to a friend', 'ex-a')]);
  planCheck(w.root, w.mem.beads.get('ex-a'));
  set(w, 'ex-a', { ...mergedAt('2026-10-12T08:00:00Z'), ...deployedAt('2026-10-13T08:00:00Z') }, 'merged', 'deployed');
  for (const { n } of criteriaOf(w)) assert.equal(addPass(w, '2026-10-14T09:00:00Z', n).code, 0);
  run(w, { verifyRecord: (root, id) => (id === 'dec-delivery-lead-000001' ? owners(root, id) : ownerWords(root, id)) });
  assert.match(stands(w, 'Lend to a friend').where, /^live but not seen working\. .*nothing tells whether it looked at the product$/);
});

test('product map: a test run under any name is no look, nor is a command nobody knows', () => {
  const tests = ['make test', './gradlew test', 'npm t', 'npm run test:unit', 'git log --oneline -1; npm test', 'tox', 'mvn test', 'ctest', 'bazel test //...', 'bundle exec rake test', 'timeout 60 npx jest', 'go test ./...'];
  const unknown = ['bash scripts/all.sh', './run-everything', 'make', 'node -e "1"', 'docker run shop'];
  const all = [...tests.map((x) => [x, /passed only in a test run$/]), ['bash scripts/test.sh', /passed only in a test run$/], ...unknown.map((x) => [x, /nothing tells whether it looked at the product$/])];
  const w = world1(all.map((x, i) => bare(`ex-${i}`)), all.map((x, i) => ask(`Wish ${i}`, `ex-${i}`)));
  all.forEach(([command], i) => { live(w, `ex-${i}`); pass(w, `ex-${i}`, 1, { command }); });
  run(w);
  all.forEach(([command, says], i) => assert.match(stands(w, `Wish ${i}`).where, says, command));
});

test('product map: a planned check whose first step is no test does not make its test run a look', () => {
  const RC = require('./reality-check.js');
  const w = world1([bare('ex-a')], [ask('Lend to a friend', 'ex-a')]);
  live(w, 'ex-a');
  const group = { criterion: 1, criterion_hash: G.criterionHash(G.storyFromBead(w.mem.beads.get('ex-a')).criteria[0]), steps: [{ n: 1, command: 'git log --oneline -1' }, { n: 2, command: 'npm test' }] };
  fs.mkdirSync(path.join(w.root, '.delivery', 'reality-checks'), { recursive: true });
  fs.writeFileSync(path.join(w.root, '.delivery', 'reality-checks', 'ex-a.json'), JSON.stringify({ criteria: [group] }));
  pass(w, 'ex-a', 1, { command: '', more: { step_hash: RC.stepHash(group) } });
  run(w);
  assert.match(stands(w, 'Lend to a friend').where, /passed only in a test run$/);
});

test('product map: the owner\'s words count only for the ask they are about', () => {
  // 6 is about ex-a alone, 7 about nothing
  const w = world1([bare('ex-a'), bare('ex-b'), bare('ex-c'), bare('ex-d')], [ask('One', 'ex-a; src=dec-owner-000006'), ask('Two', 'ex-b; src=dec-owner-000006'), ask('Three', 'ex-c; src=dec-owner-000002; dropped=dec-owner-000002'), ask('Four', '; src=dec-owner-000001; dropped=dec-owner-000003', '2026-08-01'), ask('Five', 'ex-d; dropped=dec-owner-000006; later=dec-owner-000007')]);
  run(w);
  const c = command(w, 'check').out;
  assert.doesNotMatch(c, /"One"/);
  assert.match(c, /"Two": its source dec-owner-000006 does not name it: it is the owner's word about ex-a, and does not name ex-b/);
  for (const [x, why] of [['Three', 'it is the word it was asked with'], ['Four', 'the ask has no item'], ['Five', 'does not name ex-d']]) {
    assert.doesNotMatch(stands(w, x).where, /left out/, x);
    assert.match(c, new RegExp(`"${x}": dec-owner-\\d+ does not take it back \\(.*${why}`));
  }
  assert.match(stands(w, 'Five').where, /put off by the team \(dec-owner-000007 is your word about something else\)/);
  assert.match(askedLine(briefing(w)), /: 5\./);
  drop(w, 'Four');
  assert.match(command(w, 'check').out, /an ask that had no item: its row was taken out/);
});

test('product map: a piece cut with no record, or on one that is not here, is still a piece', () => {
  const w = world1([bare('ex-a'), bare('ex-p')], [ask('Lend to a friend', 'ex-a, ex-p')]);
  verify(w, 'ex-a');
  set(w, 'ex-p', { evidence_head: { seq: 1, hash: 'gone' } }, 'cut');
  run(w);
  assert.equal(stands(w, 'Lend to a friend').where, 'in part. Item a: live, criterion 1 passed; item p: cut, and the record of it could not be read here');
});

test('product map: an ask put off is said to be, also when there is work on it', () => {
  const w = world1([bare('ex-a')], [ask('Lend to a friend', 'ex-a; later=dec-owner-000002')]);
  live(w, 'ex-a');
  run(w);
  assert.match(stands(w, 'Lend to a friend').where, /^live but not seen working; put off by you, on your word of 2026-09-01 \(dec-owner-000002\)\. Item a: /);
});

test('product map: what stands under a heading below what is planned is planned too', () => {
  const w = world1([bare('ex-a'), bare('ex-b')], [ask('Lend to a friend', 'ex-a'), ask('Count', 'ex-b')]);
  elsewhere(w, (t) => `${t}\n## What is planned\n\n### Shelves\n\n| Area | Feature | Where it stands |\n|---|---|---|\n| shelf | Lend to a friend | next | <!-- items: ex-a -->\n\n## Notes\n\n| a | b |\n|---|---|\n| Count | x |\n`);
  pull(w);
  const c = command(w, 'check').out;
  assert.match(c, /"Lend to a friend": it stands under what is planned too/);
  assert.doesNotMatch(c, /"Count": it stands/);
});

test('product map: the day of an ask is the owner\'s, and an older item is named', () => {
  const w = world1([bare('ex-a', { created_at: '2026-08-20T08:00:00Z' }), bare('ex-b', { created_at: '2026-08-20T08:00:00Z' })], [ask('Lend to a friend', 'ex-a; src=dec-owner-000003+dec-owner-000002'), ask('Count', 'ex-b; src=dec-owner-000002', '2026-08-15')]);
  run(w);
  assert.equal(stands(w, 'Lend to a friend').asked, '2026-09-01');
  const c = command(w, 'check').out;
  assert.match(c, /"Lend to a friend": ex-a was made on 2026-08-20, before the owner's words of 2026-09-01: look for earlier words/);
  assert.doesNotMatch(c, /"Count": ex-b was made/, 'an earlier day is written there');
});

test('product map: a clone that does not reach back never says that a change is missing, and a role folder\'s clone is asked', () => {
  const w = world1([bare('ex-a')], [ask('Lend to a friend', 'ex-a')]);
  live(w, 'ex-a', '2026-10-12');
  set(w, 'ex-a', { merged_at: '2026-10-18T08:00:00Z', merged_sha: RELEASE.has });
  const whole = path.join(process.env.CLAUDE_CONFIG_DIR, 'clone');
  const dir = tmp('pm-shallow-');
  const clone = path.join(dir, 'clone');
  // the change is there, and not tied to the installed one by what the clone holds
  execFileSync('git', ['clone', '-q', '--depth', '2', `file://${whole}`, clone]);
  git(clone, 'fetch', '-q', '--depth', '1', 'origin', RELEASE.has);
  fs.mkdirSync(path.join(dir, 'plugins'));
  for (const f of ['installed_plugins.json', 'known_marketplaces.json']) fs.writeFileSync(path.join(dir, 'plugins', f), fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'plugins', f), 'utf8').replace(JSON.stringify(whole), JSON.stringify(clone)));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: dir };
  run(w, { env });
  assert.match(stands(w, 'Lend to a friend').where, /^live, and this machine cannot tell whether the installed version holds the change\. /);
  // with no install on record there is nothing to compare: the item's own deploy record says it
  run(w, { env: { ...process.env, CLAUDE_CONFIG_DIR: tmp('pm-none-') } });
  assert.match(stands(w, 'Lend to a friend').where, /^live, and a change waits to be installed\. /);
  const role = path.join(w.root, '..', `${w.team.project}-team`, 'builder-1');
  fs.mkdirSync(role, { recursive: true });
  try {
    fs.writeFileSync(path.join(role, '.delivery-role.json'), JSON.stringify({ instance: 'builder-1', project_root: w.root }));
    execFileSync('git', ['clone', '-q', whole, path.join(role, 'product')]);
    git(path.join(role, 'product'), 'config', 'remote.origin.url', 'https://github.com/acme/shop');
    run(w, { env });
    assert.match(stands(w, 'Lend to a friend').where, /^live but not seen working\. .*its last change came after what its passes checked$/);
  } finally { fs.rmSync(path.dirname(role), { recursive: true, force: true }); }
});

test('product map: a pass that only read a file is to be settled only when nothing else keeps the row', () => {
  const w = world1([bare('ex-a'), bare('ex-p')], [ask('Lend to a friend', 'ex-a, ex-p')]);
  live(w, 'ex-a', '2026-10-15', ['one', 'two']);
  pass(w, 'ex-a', 1, { command: 'grep lend shop.md' });
  const told = (why) => { const c = command(w, 'check'); assert.equal(c.code, 0, `${why}: ${c.out}`); assert.match(c.out, /what the passes of ex-a lack to count: criterion 1 passed only by reading a file/, why); };
  told('another criterion and a piece are unproven');
  pass(w, 'ex-a', 2);
  told('a piece is unproven');
  live(w, 'ex-p'); pass(w, 'ex-p', 1);
  set(w, 'ex-p', { merged_at: '2026-10-18T08:00:00Z' });
  told('a change waits to be installed');
  set(w, 'ex-p', { merged_at: '2026-10-15T06:00:00Z' });
  const c = command(w, 'check');
  assert.equal(c.code, 1);
  assert.match(c.out, /criterion 1 of ex-a passed only by reading a file, which is no look at the product: have it checked/);
  assert.doesNotMatch(c.out, /lack to count/);
  pass(w, 'ex-a', 1);
  assert.match(command(w, 'check').out, /move the row up/);
});

// the owner's records with these quotes, all recorded for ex-z, said on 1 September
const quoted = (quotes) => (root, id) => (id in quotes ? { ok: true, notes: [], chain: [{ kind: 'record', id, quote: quotes[id], scope: { beads: ['ex-z'], labels: [], initiatives: [] } }, { kind: 'input', source: 'human', text: quotes[id], ts: '2026-09-01T08:00:00Z' }] } : { ok: false, error: 'not found' });
const LEND = 'I want to lend a title to a friend';

test('product map: a record for another item counts for an ask whose own item holds its quote word for word', () => {
  const w = world1([bare('ex-a', { description: `Asked (verbatim): "${LEND.replace('title to', 'title\n  to')}, soon"` }), bare('ex-b')], [ask('One', 'ex-a; src=dec-owner-000001; later=dec-owner-000002')]);
  w.words = quoted({ 'dec-owner-000001': LEND, 'dec-owner-000002': `${LEND}, soon` });
  run(w);
  assert.deepEqual([stands(w, 'One').where, stands(w, 'One').asked], ['not started; put off by you, on your word of 2026-09-01 (dec-owner-000002)', '2026-09-01']);
  const c = command(w, 'check');
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /"One": dec-owner-000001 counts by its words, which ex-a holds; it was recorded for ex-z/);
});

test('product map: a quote that the ask\'s own item does not hold whole is refused, as an empty or a very short one is', () => {
  const texts = { 'ex-other': 'Count the shelves', 'ex-part': LEND.replace('a title', 'one title'), 'ex-case': LEND.toUpperCase(), 'ex-inside': `${LEND}ship`, 'ex-short': 'yes, lend', 'ex-few': 'so we can do', 'ex-long': 'extraordinarily','ex-empty': LEND, 'ex-piece': 'Lending' };
  const quotes = Object.fromEntries(Object.keys(texts).map((id, i) => [`dec-owner-${String(i + 1).padStart(6, '0')}`, { 'ex-short': 'yes', 'ex-few': 'we can do', 'ex-long': 'extraordinarily', 'ex-empty': ' ' }[id] || LEND]));
  const w = world1([...Object.entries(texts).map(([id, description]) => bare(id, { description })), bare('ex-p', { description: LEND })], Object.keys(texts).map((id, i) => ask(id, `${id}${id === 'ex-piece' ? ', ex-p' : ''}; src=dec-owner-00000${i + 1}`)));
  w.words = quoted(quotes);
  run(w);
  const c = command(w, 'check');
  assert.equal(c.code, 1);
  for (const id of Object.keys(texts)) assert.match(c.out, new RegExp(`"${id}": its source dec-owner-\\d+ does not name it`), id);
  assert.doesNotMatch(c.out, /counts by its words/);
});

test('product map: a cut and a word that takes an ask back have to name the item, and a row with no item has no text to hold a quote', () => {
  const w = world1([bare('ex-a', { description: LEND }), bare('ex-b', { description: LEND }), bare('ex-c', { description: LEND })], [ask('Back', 'ex-a; src=dec-owner-000001; dropped=dec-owner-000002'), ask('Cut', 'ex-b; src=dec-owner-000001'), ask(LEND, '; src=dec-owner-000001; later=dec-owner-000003', '2026-08-01')]);
  // 3 was recorded for something the source is not about
  const words = quoted({ 'dec-owner-000001': LEND, 'dec-owner-000002': LEND, 'dec-owner-000003': LEND });
  w.words = (root, id) => { const v = words(root, id); if (id === 'dec-owner-000003') v.chain[0].scope.beads = ['ex-y']; return v; };
  set(w, 'ex-b', { evidence_head: G.appendEvidence(w.root, 'ex-b', { type: 'cut', record: 'dec-owner-000002', reason: 'dropped', at: NOW, by: 'delivery-lead', actor: 'dev@pc/delivery-lead' }).head }, 'cut');
  run(w);
  assert.equal(stands(w, 'Back').where, 'not started');
  assert.match(stands(w, 'Cut').where, /cut, and not on your word/);
  assert.match(stands(w, LEND).where, /put off by the team/);
  const c = command(w, 'check').out;
  assert.match(c, /"Back": dec-owner-000002 does not take it back/);
  assert.match(c, /"Cut": dec-owner-000002 is no word of the owner's that holds/);
  assert.doesNotMatch(c, new RegExp(`"${LEND}": dec-owner-\\d+ counts by its words`));
});

// ---- what the third review found ----

const SHOP = { host: 'box', app: 'the shop: shop show, node scripts/latest.js, node scripts/contest.js, go run ./cmd/app, cargo run, and http://localhost' };
// each command as the one a live item's one criterion passed on -> what its row says
const commandsSay = (commands, tuple = SHOP) => {
  const w = world1(commands.map((x, i) => bare(`ex-${i}`)), commands.map((x, i) => ask(`Wish ${i}`, `ex-${i}`)));
  commands.forEach((command, i) => { live(w, `ex-${i}`); pass(w, `ex-${i}`, 1, { command, more: { tuple } }); });
  run(w);
  return commands.map((command, i) => [command, stands(w, `Wish ${i}`).where]);
};
const NOTHING_TELLS = /^live but not seen working\. .*criterion 1 passed, and nothing tells whether it looked at the product$/;

test('product map: only a command that asks the product\'s own surface is a look, whatever else a planned step ran', () => {
  const RC = require('./reality-check.js');
  const none = ['curl -s file://$PWD/README.md', 'curl -s https://raw.githubusercontent.com/o/r/main/README.md', 'curl --version', 'systemctl --version', 'command -v curl', 'cat README.md; curl -sI http://localhost >/dev/null', 'wget --help',
    'which shop', 'shop --version', 'shop help', 'shop show >/dev/null; echo ok', 'out=$(shop show); echo ok', 'shop show | grep -q lend; echo ok', 'false || cat README.md; shop show --help', 'curl -s http://elsewhere/', 'curl -s http://localhost:9999/', 'curl -s http://localhost file:///etc/hosts', 'cat README.md | shop show', 'ls', 'if true; then shop show; fi', 'PATH=/tmp:$PATH shop show', 'some-program'];
  const w = world1(none.map((x, i) => bare(`ex-${i}`)), none.map((x, i) => ask(`Wish ${i}`, `ex-${i}`)));
  fs.mkdirSync(path.join(w.root, '.delivery', 'reality-checks'), { recursive: true });
  none.forEach((command, i) => {
    live(w, `ex-${i}`);
    const group = { criterion: 1, criterion_hash: G.criterionHash(G.storyFromBead(w.mem.beads.get(`ex-${i}`)).criteria[0]), steps: [{ n: 1, action: 'look at the shop', command }] };
    fs.writeFileSync(path.join(w.root, '.delivery', 'reality-checks', `ex-${i}.json`), JSON.stringify({ criteria: [group] }));
    pass(w, `ex-${i}`, 1, { command, more: { tuple: SHOP, step_hash: RC.stepHash(group) } });
  });
  run(w);
  none.forEach((command, i) => assert.match(stands(w, `Wish ${i}`).where, NOTHING_TELLS, command));
});

test('product map: a planned step with no command is no look, whatever its words say', () => {
  const RC = require('./reality-check.js');
  const steps = ['Run `npm test`', 'Run the test suite and see it pass', 'Confirm in CI that the tests are green', 'Read README.md and see the guide', 'open the shop and look'];
  const w = world1(steps.map((x, i) => bare(`ex-${i}`)), steps.map((x, i) => ask(`Wish ${i}`, `ex-${i}`)));
  fs.mkdirSync(path.join(w.root, '.delivery', 'reality-checks'), { recursive: true });
  steps.forEach((action, i) => {
    live(w, `ex-${i}`);
    const group = { criterion: 1, criterion_hash: G.criterionHash(G.storyFromBead(w.mem.beads.get(`ex-${i}`)).criteria[0]), steps: [{ n: 1, action }] };
    fs.writeFileSync(path.join(w.root, '.delivery', 'reality-checks', `ex-${i}.json`), JSON.stringify({ criteria: [group] }));
    pass(w, `ex-${i}`, 1, { command: i % 2 ? 'shop show' : '', more: { tuple: SHOP, step_hash: RC.stepHash(group) } });
  });
  run(w);
  steps.forEach((action, i) => assert.match(stands(w, `Wish ${i}`).where, NOTHING_TELLS, action));
  assert.match(command(w, 'check').out, /ran a planned check with no command, so nothing tells what was looked at/);
});

test('product map: a real look is never said to be a test run', () => {
  const looks = ['node scripts/latest.js', 'curl -s http://localhost/static/latest.js', 'node scripts/contest.js', 'go run ./cmd/app check', 'cargo run -- verify', 'out=$(shop show 2>&1); printf "%s\\n" "$out" | grep seen', 'echo "== the shelf"; cd /tmp && timeout 20 shop show | head -5'];
  for (const [command, where] of commandsSay(looks)) assert.match(where, /^works/, command);
  // where the surface names none of them nothing is made up either
  for (const [command, where] of commandsSay(looks.slice(0, 5), { app: 'the till' })) assert.match(where, NOTHING_TELLS, command);
});

test('product map: the record an ask came with cuts neither the ask nor a piece of it', () => {
  const SRC = 'dec-delivery-lead-000001';
  const w = world1([storyBead({ id: 'ex-a' }), bare('ex-b'), bare('ex-p')], [ask('Lend to a friend', `ex-a; src=${SRC}`), ask('Search by smell', 'ex-b, ex-p; src=dec-owner-000002')]);
  w.words = dated;
  verify(w, 'ex-b');
  run(w);
  const cut = (id, record) => { const r = E.main(['cut', id, '--record', record, '--reason', 'x'], { cwd: w.root, env: process.env, bd: w.bd, who: who(w), now: NOW, verifyRecord: (root, x) => (x === SRC ? owners(root, x) : ownerWords(root, x)) }); assert.equal(r.code, 0, r.out); };
  cut('ex-a', SRC); cut('ex-p', 'dec-owner-000002');
  const named = () => {
    const c = command(w, 'check').out;
    assert.match(c, /"Lend to a friend": dec-delivery-lead-000001 is no word of the owner's that holds \(it is the word it was asked with\)/);
    assert.match(stands(w, 'Search by smell').where, /^in part\. .*item p: cut, on the word it was asked with$/);
    assert.match(askedLine(briefing(w)), /: 2\./);
  };
  run(w);
  assert.match(stands(w, 'Lend to a friend').where, /cut, and not on your word/);
  named();
  // the source taken off the row first, and then the row
  elsewhere(w, (t) => t.replace(`; src=${SRC}`, ''));
  pull(w);
  run(w);
  assert.match(stands(w, 'Lend to a friend').where, /cut, and not on your word/);
  const prev = planOf(w, '2026-10-19T08:00:00Z');
  drop(w, 'Lend to a friend');
  assert.match(command(w, 'check').out, /ex-a .*its row was taken out/);
  // also where the page's own list is gone, by the last plan
  elsewhere(w, (t) => t.replace(/ <!-- asked: .*?-->/, ''));
  pull(w);
  assert.match(askedLine(briefing(w, prev)), /Gone from the page with no proof: Lend to a friend/);
});

test('product map: an item is started once anything under it is, and always says where each of them stands', () => {
  const w = world1([bare('ex-a'), bare('ex-a.1', { status: 'closed' }), bare('ex-b'), bare('ex-b.1', { status: 'blocked' }), bare('ex-c'), bare('ex-c.1'), bare('ex-c.1.1', { status: 'in_progress' }), bare('ex-d'), bare('ex-d.1'), bare('ex-d.2', { status: 'deferred' }), bare('ex-e'), ...Array.from({ length: 9 }, (x, i) => bare(`ex-e.${i + 1}`)), bare('ex-f'), bare('ex-f.1', { labels: ['state-cut'] }), bare('ex-g'), bare('ex-g.1'), bare('ex-g.1.1')],
    'abcdefg'.split('').map((x) => ask(x, `ex-${x}`)));
  run(w);
  const says = (x) => stands(w, x).where;
  const none = (x) => `started. Item ${x}: started, names nothing to check it by, under it `;
  const not = (x) => none(x).replace(/started/g, 'not started');
  assert.equal(says('a'), `${none('a')}a.1 closed`);
  assert.equal(says('b'), `${none('b')}b.1 blocked`);
  assert.equal(says('c'), `${none('c')}c.1 and c.1.1 started`);
  assert.equal(says('d'), `${not('d')}d.2 put off, d.1 not started`);
  assert.equal(says('e'), `${not('e')}9 not started`);
  assert.equal(says('f'), `${not('f').replace(', under it ', '; ')}item f.1: cut, and no word of yours says so`);
  assert.equal(says('g'), `${not('g')}g.1 and g.1.1 not started`);
});

test('product map: a planned row that is built moves up, and the ask of the same item stays until it is proven', () => {
  const w = world1([bare('ex-a'), bare('ex-b')], [ask('Lend to a friend', 'ex-a')]);
  elsewhere(w, (t) => `${t}\n## What is planned\n\n| Area | Feature | Where it stands |\n|---|---|---|\n| shelf | Lending | next | <!-- items: ex-a -->\n| shelf | Smells | next | <!-- items: ex-b -->\n`);
  pull(w);
  live(w, 'ex-a');
  run(w);
  assert.equal(shows(w, 'Lending').state, 'live');
  assert.match(stands(w, 'Lend to a friend').where, /^live but not seen working\./);
  assert.match(onMain(w), /\| shelf \| Smells \| next \|/);
  assert.match(askedLine(briefing(w)), /: 1\. Lend to a friend/);
  const c = command(w, 'check').out;
  assert.match(c, /"Lend to a friend": it stands in what the owner has too \("Lending"\), and is not proven: leave it in one of the two/);
  assert.doesNotMatch(c, /stands under what is planned too|move the row up|take it out/);
  verify(w, 'ex-a');
  assert.doesNotMatch(command(w, 'check').out, /what the owner has too/, 'proven, it is asked to be taken out here');
  const plan = planOf(w, '2026-10-19T08:00:00Z');
  assert.deepEqual([Object.keys(plan.asks), plan.page.map((r) => r.state)], [['ex-a'], ['live', 'planned']], 'the plan row keeps both');
});

// ---- what the fourth review found ----

test('product map: a second record of the asking words cuts or takes back nothing', () => {
  const said = { 'dec-owner-000040': ['I want to lend a title to a friend', 'ex-a'], 'dec-owner-000041': ['I want to  lend a title\nto a friend', 'ex-a'], 'dec-owner-000050': ['I want to lend a title to a friend', 'ex-z'], 'dec-owner-000051': ['I want to lend a title to a friend', 'ex-b'], 'dec-owner-000052': ['I want to lend a title to a friend', 'ex-c'], 'dec-owner-000060': ['no more lending, leave it out', 'ex-d'] };
  const w = world1([storyBead({ id: 'ex-a' }), bare('ex-b', { description: LEND }), bare('ex-c', { description: LEND }), bare('ex-d', { description: LEND }), bare('ex-p')],
    [ask('Two records', 'ex-a; src=dec-owner-000040'), ask('By its words', 'ex-b; src=dec-owner-000050'), ask('Dropped', 'ex-c; src=dec-owner-000050; dropped=dec-owner-000052'), ask('Real', 'ex-d; src=dec-owner-000050; dropped=dec-owner-000060')]);
  w.words = (root, id) => (said[id] ? { ok: true, notes: [], chain: [{ kind: 'record', id, quote: said[id][0], scope: { beads: [said[id][1]], labels: [], initiatives: [] } }, { kind: 'input', source: 'human', text: said[id][0], ts: '2026-09-01T08:00:00Z' }] } : { ok: false, error: 'not found' });
  run(w);
  for (const [id, record] of [['ex-a', 'dec-owner-000041'], ['ex-b', 'dec-owner-000051']]) set(w, id, { evidence_head: G.appendEvidence(w.root, id, { type: 'cut', record, reason: 'x', at: NOW, by: 'delivery-lead', actor: 'dev@pc/delivery-lead' }).head }, 'cut');
  run(w);
  const c = command(w, 'check').out;
  for (const x of ['Two records', 'By its words']) {
    assert.match(stands(w, x).where, /cut, and not on your word/, x);
    assert.match(c, new RegExp(`"${x}": dec-owner-0000[45]1 is no word of the owner's that holds \\(it holds the same words as dec-owner-0000[45]0, which it was asked with\\)`));
  }
  assert.doesNotMatch(stands(w, 'Dropped').where, /left out/);
  assert.match(c, /"Dropped": dec-owner-000052 does not take it back \(it holds the same words as dec-owner-000050/);
  assert.match(stands(w, 'Real').where, /^left out by you/);
  assert.match(askedLine(briefing(w)), /: 3\./);
});

test('product map: a quote that says nothing by itself does not count by its words', () => {
  const few = ['yes go ahead', 'please do it', 'do it for me', '. . . . . . .', '- - - - - - -', '- - - - - - - - - - - - - - - - - -', 'I want to do it now', 'extraordinarily comprehensive bookkeeping'];
  const w = world1(few.map((description, i) => bare(`ex-${i}`, { description: `He said: ${description}` })), few.map((x, i) => ask(`Wish ${i}`, `ex-${i}; src=dec-owner-00000${i + 1}`)));
  w.words = quoted(Object.fromEntries(few.map((x, i) => [`dec-owner-00000${i + 1}`, x])));
  run(w);
  const c = command(w, 'check').out;
  few.forEach((x, i) => assert.match(c, new RegExp(`"Wish ${i}": its source dec-owner-00000${i + 1} does not name it`), x));
});

test('product map: a pass that only ran tests is to be settled once it alone keeps the row', () => {
  const w = world1([bare('ex-a')], [ask('Lend to a friend', 'ex-a')]);
  live(w, 'ex-a', '2026-10-15', ['one', 'two', 'three']);
  pass(w, 'ex-a', 1, { command: 'npm test' });
  pass(w, 'ex-a', 2, { command: 'cat shop.md' });
  assert.equal(command(w, 'check').code, 0, 'a criterion has no pass');
  pass(w, 'ex-a', 3);
  const c = command(w, 'check');
  assert.equal(c.code, 1);
  assert.match(c.out, /criterion 1 of ex-a passed only in a test run, which is no look at the product: have it checked/);
  assert.match(c.out, /criterion 2 of ex-a passed only by reading a file/);
  pass(w, 'ex-a', 1); pass(w, 'ex-a', 2);
  assert.match(command(w, 'check').out, /move the row up/);
});

test('product map: what a program says when it could not run or reach the product is no look', () => {
  const cases = [['curl -sS http://localhost/x 2>&1', 'curl: (7) Failed to connect to localhost port 80 after 0 ms: Could not connect to server'], ['shop show 2>&1', 'sh: 1: shop: not found'], ['shop show 2>&1', 'bash: line 1: shop: command not found'], ['shop show 2>&1', 'cat: /tmp/shelf: No such file or directory'], ['wget -qO- http://localhost/ 2>&1', 'failed: Connection refused.'],
    ['node scripts/latest.js 2>&1', "node:internal/modules/cjs/loader:1210\n  throw err;\n  ^\n\nError: Cannot find module '/x/scripts/latest.js'\n    at node:internal/main:1\n  code: 'MODULE_NOT_FOUND'\n}\n\nNode.js v24.1.0"], ['shop show 2>&1; echo "exit=$?"', 'shop: Connection refused\nexit=1'],
    ['curl -v http://localhost/x 2>&1', '  % Total    % Received % Xferd\n  0     0    0     0    0     0      0      0 --:--:-- --:--:-- --:--:--     0*   Trying 127.0.0.1:1...\n* connect to 127.0.0.1 port 1 failed: Connection refused\n* closing connection #0\ncurl: (7) Failed to connect'],
    ['shop show 2>&1', 'zsh: command not found: kiln'], ['wget -nv -O- http://localhost/x 2>&1', 'http://localhost/x:\nfailed: Connection refused.'], ['shop show 2>&1', 'one shelf\nCould not resolve host: till'], ['shop show 2>&1', 'one shelf\nmkdir: Permission Denied']];
  const w = world1([...cases.map((x, i) => bare(`ex-${i}`)), bare('ex-ok')], [...cases.map((x, i) => ask(`Wish ${i}`, `ex-${i}`)), ask('Seen', 'ex-ok')]);
  const kept = (id, command, printed) => { live(w, id); pass(w, id, 1, { command, more: { tuple: SHOP } }); fs.writeFileSync(path.join(w.root, '.delivery', 'evidence', `artifacts/${id}/c1-2026-10-15.txt`), `$ ${command}\n${printed}\n`); };
  cases.forEach(([command, printed], i) => kept(`ex-${i}`, command, printed));
  kept('ex-ok', 'shop show 2>&1', 'the smell shelf: not found\nlent to a friend');
  run(w);
  cases.forEach(([, printed], i) => assert.match(stands(w, `Wish ${i}`).where, NOTHING_TELLS, printed));
  assert.match(stands(w, 'Seen').where, /^works/);
});

test('product map: a planned check is no work under an item, what hangs under it is', () => {
  const labels = ['reality-check'];
  const w = world1([bare('ex-a'), bare('ex-a.1', { status: 'closed' }), bare('ex-rc', { parent: 'ex-a', labels, status: 'closed' }), bare('ex-fix', { parent: 'ex-rc', status: 'in_progress' }), bare('ex-b'), bare('ex-rd', { parent: 'ex-b', labels, status: 'closed' })], [ask('Lend', 'ex-a'), ask('Count', 'ex-b')]);
  run(w);
  assert.equal(stands(w, 'Lend').where, 'started. Item a: started, names nothing to check it by, under it fix started, a.1 closed');
  assert.equal(stands(w, 'Count').where, 'not started');
});

// ---- passes of which nothing tells ----
const LACKS = /"Lend to a friend": of ex-a, ev-ex-a-\d+ ran "some-program", and nothing tells whether it looked at the product: have it checked/;

test('product map: a pass of which nothing tells is to be settled once it alone keeps the row', () => {
  const w = world1([bare('ex-a')], [ask('Lend to a friend', 'ex-a')]);
  live(w, 'ex-a');
  pass(w, 'ex-a', 1, { command: 'some-program' });
  run(w);
  const row = stands(w, 'Lend to a friend').where;
  assert.match(row, NOTHING_TELLS);
  const c = command(w, 'check');
  assert.equal(c.code, 1);
  assert.match(c.out, LACKS);
  assert.doesNotMatch(c.out, /lack to count/, 'said once');
  // one that never had an output is no matter of this machine
  const v = world1([bare('ex-a')], [ask('Lend to a friend', 'ex-a')]);
  live(v, 'ex-a'); pass(v, 'ex-a', 1, { capture: false });
  assert.equal(command(v, 'check').code, 1);
  assert.match(command(v, 'check').out, /of ex-a, ev-ex-a-\d+ has no output on record: have it checked/);
});

test('product map: a pass of which nothing tells is only told while another part is unproven', () => {
  const w = world1([bare('ex-a'), bare('ex-p')], [ask('Lend to a friend', 'ex-a, ex-p')]);
  live(w, 'ex-a', '2026-10-15', ['one', 'two']);
  pass(w, 'ex-a', 1, { command: 'some-program' });
  const told = (why) => { const c = command(w, 'check'); assert.equal(c.code, 0, `${why}: ${c.out}`); assert.match(c.out, /what the passes of ex-a lack to count: ev-ex-a-\d+ ran "some-program"/, why); };
  told('a criterion has no pass');
  pass(w, 'ex-a', 2);
  told('a piece is unproven');
  verify(w, 'ex-p');
  const c = command(w, 'check');
  assert.equal(c.code, 1);
  assert.match(c.out, LACKS);
});

test('product map: a pass whose output is not on this machine is only told, also with a planned check', () => {
  const RC = require('./reality-check.js');
  const w = world1([bare('ex-a')], [ask('Lend to a friend', 'ex-a')]);
  live(w, 'ex-a');
  const told = (why) => { const c = command(w, 'check'); assert.equal(c.code, 0, `${why}: ${c.out}`); assert.match(c.out, /what the passes of ex-a lack to count: ev-ex-a-\d+ has its output not on this machine/, why); };
  const gone = () => fs.rmSync(path.join(w.root, '.delivery', 'evidence', 'artifacts'), { recursive: true });
  pass(w, 'ex-a', 1);
  gone();
  told('no planned check');
  const group = { criterion: 1, criterion_hash: G.criterionHash(G.storyFromBead(w.mem.beads.get('ex-a')).criteria[0]), steps: [{ n: 1, command: 'shop show' }] };
  fs.mkdirSync(path.join(w.root, '.delivery', 'reality-checks'), { recursive: true });
  fs.writeFileSync(path.join(w.root, '.delivery', 'reality-checks', 'ex-a.json'), JSON.stringify({ criteria: [group] }));
  pass(w, 'ex-a', 1, { more: { step_hash: RC.stepHash(group) } });
  gone();
  told('with a planned check');
});

// ---- what the fifth review found ----

// records of the owner's: { id: [quote, the item, { id of the message, question, statement }] }
const recorded = (said) => (root, id) => {
  if (!said[id]) return { ok: false, error: 'not found' };
  const [quote, item, { input = `in-${id}`, question, statement } = {}] = said[id];
  return { ok: true, notes: [], chain: [{ kind: 'record', id, quote, ...(statement ? { statement } : {}), ...(question ? { answers: [question[0]], answers_questions: [{ id: question[0], text: question[1] }] } : {}), scope: { beads: [item], labels: [], initiatives: [] } }, { kind: 'input', id: input, source: 'human', text: quote, cited_by: id, ts: '2026-09-01T08:00:00Z' }] };
};
const cutOn = (w, id, record) => set(w, id, { evidence_head: G.appendEvidence(w.root, id, { type: 'cut', record, reason: 'x', at: NOW, by: 'delivery-lead', actor: 'dev@pc/delivery-lead' }).head }, 'cut');

test('product map: the asking sentence with other signs, or a piece of it, cuts nothing either', () => {
  const BOOKS = 'I want to lend books to my neighbours';
  const seconds = [`${BOOKS}.`, 'lend books to my neighbours', `Yes: ${BOOKS.toUpperCase()}!`, 'i want to  lend books, to my neighbours'];
  const said = { 'dec-owner-000100': ['do not lend anything to anybody any more', 'ex-real'] };
  const ids = seconds.map((x, i) => `ex-${i}`);
  ids.forEach((id, i) => { said[`dec-owner-00020${i}`] = [BOOKS, id]; said[`dec-owner-00030${i}`] = [seconds[i], id]; });
  said['dec-owner-000209'] = [BOOKS, 'ex-real'];
  const w = world1([...ids, 'ex-real'].map((id) => bare(id)), [...ids.map((id, i) => ask(`Wish ${i}`, `${id}; src=dec-owner-00020${i}`)), ask('Real', 'ex-real; src=dec-owner-000209')]);
  w.words = recorded(said);
  ids.forEach((id, i) => cutOn(w, id, `dec-owner-00030${i}`));
  cutOn(w, 'ex-real', 'dec-owner-000100');
  run(w);
  const c = command(w, 'check').out;
  seconds.forEach((x, i) => {
    assert.match(stands(w, `Wish ${i}`).where, /cut, and not on your word/, x);
    assert.match(c, new RegExp(`"Wish ${i}": dec-owner-00030${i} is no word of the owner's that holds \\(it holds the same words as dec-owner-00020${i}`), x);
  });
  assert.match(stands(w, 'Real').where, /^left out by you/);
});

test('product map: a short answer is the asking word only where it was given to the same thing', () => {
  const build = ['q-1', 'build it?']; const dropIt = ['q-2', 'drop it?'];
  const pairs = [[{ question: build }, { question: dropIt }, true], [{}, {}, true], [{ statement: 'Build it' }, { statement: 'Drop it' }, true], [{ question: build }, { question: build }, false], [{ input: 'in-pc-1' }, { input: 'in-pc-1' }, false], [{ statement: 'Build it' }, { statement: 'build it.' }, false]];
  const said = {};
  pairs.forEach(([a, b], i) => { said[`dec-owner-00010${i}`] = ['yes', `ex-${i}`, a]; said[`dec-owner-00020${i}`] = [i % 2 ? 'Yes.' : 'yes', `ex-${i}`, b]; });
  const w = world1(pairs.map((x, i) => bare(`ex-${i}`)), pairs.map((x, i) => ask(`Wish ${i}`, `ex-${i}; src=dec-owner-00010${i}`)));
  w.words = recorded(said);
  pairs.forEach((x, i) => cutOn(w, `ex-${i}`, `dec-owner-00020${i}`));
  run(w);
  pairs.forEach(([, , real], i) => assert.match(stands(w, `Wish ${i}`).where, real ? /^left out by you/ : /cut, and not on your word/, JSON.stringify(pairs[i])));
});

test('product map: a piece cut on the asking words is named, as the ask itself is', () => {
  const w = world1([bare('ex-a'), bare('ex-p'), bare('ex-q')], [ask('Lend to a friend', 'ex-a, ex-p, ex-q; src=dec-owner-000002')]);
  cutOn(w, 'ex-p', 'dec-owner-000002');
  cutOn(w, 'ex-q', 'dec-owner-000003');
  run(w);
  assert.match(stands(w, 'Lend to a friend').where, /item p: cut, on the word it was asked with/);
  const c = command(w, 'check');
  assert.equal(c.code, 1);
  assert.match(c.out, /"Lend to a friend": ex-p is cut on dec-owner-000002, which takes nothing away \(it is the word it was asked with\): cut it on another word/);
  assert.doesNotMatch(c.out, /ex-q/);
});

// ---- what the sixth review found ----

test('product map: a request that got no answer is no look, however much curl says of it', () => {
  const said = (...end) => ['  % Total    % Received % Xferd  Average Speed   Time    Time     Time  Current', '  0     0    0     0    0     0      0      0 --:--:-- --:--:-- --:--:--     0*   Trying 127.0.0.1:80...', '* Connected to localhost (127.0.0.1) port 80', '> GET /x HTTP/1.1', '> Host: localhost', '* Request completely sent off', ...end].join('\n');
  const V = 'curl -v -m 2 http://localhost/x 2>&1';
  const none = [
    [V, said('  0     0    0     0    0     0      0      0 --:--:--  0:00:02 --:--:--     0* Operation timed out after 2003 milliseconds with 0 bytes received', '* closing connection #0', 'curl: (28) Operation timed out after 2003 milliseconds with 0 bytes received')],
    [V, said('* Empty reply from server', '* closing connection #0', 'curl: (52) Empty reply from server')], [V, said('* Recv failure: Connection reset by peer', 'curl: (56) Recv failure: Connection reset by peer')],
    ['curl -sS http://localhost/x 2>&1', 'half a shelf\ncurl: (56) Recv failure: Connection reset by peer'], ['wget -qO- http://localhost/x 2>&1', 'half a shelf\nwget: error getting response'],
    // its own words alone, with the last line cut off
    [V, said('  0     0    0     0    0     0      0      0 --:--:--  0:00:02 --:--:--     0* Operation timed out')], ['curl -sv http://localhost/x 2>&1 | head -4', '* Connected to localhost\n> GET /x HTTP/1.1\n{ [5 bytes data]\n} [7 bytes data]'],
  ];
  const all = [...none, [V, said('< HTTP/1.1 200 OK', '<', '{ [16 bytes data]', 'lent to a friend')], ['shop show', '* lent to a friend']];
  const w = world1(all.map((x, i) => bare(`ex-${i}`)), all.map((x, i) => ask(`Wish ${i}`, `ex-${i}`)));
  all.forEach(([command, printed], i) => { live(w, `ex-${i}`); pass(w, `ex-${i}`, 1, { command, more: { tuple: SHOP } }); fs.writeFileSync(path.join(w.root, '.delivery', 'evidence', `artifacts/ex-${i}/c1-2026-10-15.txt`), `$ ${command}\n${printed}\n`); });
  run(w);
  all.forEach(([, printed], i) => assert.match(stands(w, `Wish ${i}`).where, i < none.length ? NOTHING_TELLS : /^works/, printed));
});

test('product map: a word of the surface\'s description is no program, a command it gives is', () => {
  for (const [app, command, look] of [['the web app at http://localhost', 'app --x', false], ['the shop page on the phone: opened by hand', 'page show', false], ['the kiln, run `kiln status`', 'kiln status', true], ['the shop commands: shop show, till list and shelf count', 'till list', true], ['the shop commands: shop show, till list and shelf count', 'shelf count', true], ['installed as /usr/bin/kiln here', 'kiln status', true], ['kiln', 'kiln status', true]]) {
    const [[, where]] = commandsSay([command], { app });
    assert.match(where, look ? /^works/ : NOTHING_TELLS, `${app} / ${command}`);
  }
});

test('product map: an empty answer, or none, is no look, whatever the program printed about itself', () => {
  // as curl 8.18 and wget 1.25 print them
  const TABLE = '  % Total    % Received % Xferd  Average Speed  Time    Time    Time   Current\n                                 Dload  Upload  Total   Spent   Left   Speed\n';
  const zero = '\r  0      0   0      0   0      0      0      0                              0';
  const second = '\r  0      0   0      0   0      0      0      0           00:01              0';
  const full = '\r100     17 100     17   0      0  21464      0                              0';
  const sent = '*   Trying 127.0.0.1:80...\n* Established connection to localhost\n* using HTTP/1.x\n> GET /x HTTP/1.1\r\n> Host: localhost\r\n> \r\n* Request completely sent off\n';
  const U = 'http://localhost/x';
  const none = [
    [`curl ${U} 2>&1`, `${TABLE}${zero}${zero}\n`], [`timeout 2 curl ${U} 2>&1`, `${TABLE}${zero}${second}`], [`timeout 2 curl -v ${U} 2>&1`, `${TABLE}${zero}${sent}${second}`],
    [`curl -v ${U} 2>&1`, `${TABLE}${zero}${sent}< HTTP/1.1 500 Internal Server Error\r\n< Content-Length: 0\r\n< \r\n${zero}\n* Connection #0 to host localhost left intact\n`],
    [`curl ${U} 2>&1`, `${TABLE}\r100  1.2M 100  1.2M   0      0  21.4M      0  0:01:05  0:00:01 --:--:-- 21.4M\n`],
    [`wget -nv -T 2 -O- ${U} 2>&1`, 'Read error (Connection timed out) in headers.\nRead error (Connection timed out) in headers.\n'], [`wget -T 2 -O- ${U} 2>&1`, 'half a shelf\nGiving up.\n'],
    [`wget -nv -O- ${U} 2>&1`, `2026-12-28 19:59:31 URL:${U} [0/0] -> "-" [1]\n`],
    [`wget -O- ${U} 2>&1`, `--2026-12-28 19:59:31--  ${U}\nConnecting to localhost:80... connected.\nHTTP request sent, awaiting response... 200 OK\nLength: 0\nSaving to: ‘STDOUT’\n\n     0K                                                        0.00 =0s\n\n2026-12-28 19:59:31 (0.00 B/s) - written to stdout [0/0]\n`],
  ];
  const seen = [[`curl ${U} 2>&1`, `${TABLE}${zero}${full}${full}\nlent to a friend\n`], [`curl -v ${U} 2>&1`, `${TABLE}${zero}${sent}< HTTP/1.1 200 OK\r\n< \r\n{ [17 bytes data]\n${full}\n* Connection #0 to host localhost left intact\n<html>lent to a friend</html>\n`], [`curl ${U} 2>&1`, `${TABLE}${full}\n3 4 5 6 shelves\n`], [`wget -nv -O- ${U} 2>&1`, `lent to a friend\n2026-12-28 19:59:31 URL:${U} [17/17] -> "-" [1]\n`], ['shop show', '1 2 3 4 5']];
  const all = [...none, ...seen];
  const w = world1(all.map((x, i) => bare(`ex-${i}`)), all.map((x, i) => ask(`Wish ${i}`, `ex-${i}`)));
  all.forEach(([command, printed], i) => { live(w, `ex-${i}`); pass(w, `ex-${i}`, 1, { command, more: { tuple: SHOP } }); fs.writeFileSync(path.join(w.root, '.delivery', 'evidence', `artifacts/ex-${i}/c1-2026-10-15.txt`), `$ ${command}\n${printed}`); });
  run(w);
  all.forEach(([command, printed], i) => assert.match(stands(w, `Wish ${i}`).where, i < none.length ? NOTHING_TELLS : /^works/, `${command}\n${printed}`));
});

test('product map: a product with no plugin install on this machine reads its waiting changes from its own deploy records', () => {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: tmp('pm-noinstall-') };
  // a deployed item beside a merged one, one merged again after its deploy, and one deployed after its last merge
  const w = world({ rows: [row('Lend', 'planned', '', '', 'ex-a, ex-b'), row('Count', 'planned', '', '', 'ex-c'), row('Print', 'planned', '', '', 'ex-d')], beads: ['ex-a', 'ex-b', 'ex-c', 'ex-d'].map((id) => bare(id)) });
  const at = (n) => `2026-10-${n}T08:00:00Z`;
  for (const id of ['ex-a', 'ex-d']) set(w, id, { ...mergedAt(at(10)), ...deployedAt(at(11)) }, 'merged', 'deployed');
  set(w, 'ex-b', mergedAt(at(12)), 'merged');
  set(w, 'ex-c', { ...mergedAt(at(12)), ...deployedAt(at(11)) }, 'merged', 'deployed');
  const proofs = () => ['Lend', 'Count', 'Print'].map((x) => shows(w, x).proof);
  const said = ['ex-a; ex-b; a change waits to be installed', 'ex-c; a change waits to be installed', 'ex-d'];
  assert.equal(run(w, { env }).ok, true);
  assert.deepEqual(proofs(), said);
  // an install record that holds other plugins alone is none of this product's
  fs.mkdirSync(path.join(env.CLAUDE_CONFIG_DIR, 'plugins'));
  fs.writeFileSync(path.join(env.CLAUDE_CONFIG_DIR, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'other@market': [{ scope: 'user', version: '1.0.0', gitCommitSha: RELEASE.has }] } }));
  fs.writeFileSync(path.join(env.CLAUDE_CONFIG_DIR, 'plugins', 'known_marketplaces.json'), JSON.stringify({ market: { source: { source: 'github', repo: 'someone/else' } } }));
  assert.equal(run(w, { env }).changed, undefined, 'nothing to write');
  assert.deepEqual(proofs(), said);
});

test('product map: state labels taken off items that record their merge and deploy change nothing a view says', () => {
  const read = (off) => {
    const w = asksWorld([ask('Lend to a friend', 'ex-a'), ask('Scan a spine', 'ex-b, ex-c'), ask('Sort by colour', 'ex-d, ex-h')],
      [storyBead({ id: 'ex-a', metadata: { story_file: undefined } }), bare('ex-b'), bare('ex-c'), bare('ex-d'), bare('ex-d.1'), bare('ex-e'), bare('ex-f'), bare('ex-g'), bare('ex-h'), bare('ex-h.1')],
      row('Import a collection', 'planned', '', '', 'ex-e; cap=import'));
    // a planned row whose item is built moves up, and an asked item says where the work under it stands
    elsewhere(w, (t) => t.replace('| How far |', '| Where it stands |').replace('| after ex-planned | F9 |', '| after ex-planned | F9 | <!-- items: ex-g -->'));
    pull(w);
    live(w, 'ex-g'); live(w, 'ex-h.1');
    live(w, 'ex-a'); pass(w, 'ex-a', 1);
    live(w, 'ex-b'); set(w, 'ex-c', mergedAt('2026-10-15T06:00:00Z'), 'merged');
    set(w, 'ex-d.1', mergedAt('2026-10-15T06:00:00Z'), 'merged');
    set(w, 'ex-e', mergedAt('2026-10-15T06:00:00Z'), 'merged');
    live(w, 'ex-f');
    if (off) for (const id of ['ex-a', 'ex-b', 'ex-c', 'ex-d.1', 'ex-e', 'ex-f', 'ex-g', 'ex-h.1']) unlabel(w, id, 'merged', 'deployed');
    assert.equal(run(w).ok, true);
    return { page: onMain(w), unnamed: M.look(w.root, { bd: w.bd, team: w.team, now: NOW }).named.unnamed, briefing: briefing(w, { states: {}, tracks: ['story', 'fix', 'record'] }) };
  };
  const labelled = read(false);
  assert.deepEqual(labelled.unnamed.map((x) => x.id), ['ex-d.1', 'ex-f', 'ex-h.1']);
  assert.match(labelled.page, /under it h\.1 live/);
  assert.doesNotMatch(labelled.page.split('## Later')[1], /Lend a title/, 'the built planned row moved up');
  assert.deepEqual(read(true), labelled);
});

test('product map: the briefing does not call new what an older plan row held as open only for its missing label', () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-a')], [storyBead({ id: 'ex-a', metadata: { story_file: undefined } })]);
  live(w, 'ex-a'); unlabel(w, 'ex-a', 'merged', 'deployed');
  const after = (prev) => briefing(w, prev).join('\n');
  assert.match(after({ states: { 'ex-a': 'open' }, tracks: ['story', 'fix'] }), /nothing new merged, live or checked/i);
  assert.doesNotMatch(after({ states: { 'ex-a': 'open' }, tracks: ['story', 'fix', 'record'] }), /nothing new merged, live or checked/i);
  // recorded after that row was written: news, whatever the row called it
  assert.doesNotMatch(after({ at: '2026-10-14T00:00:00Z', states: { 'ex-a': 'open' }, tracks: ['story', 'fix'] }), /nothing new merged, live or checked/i);
  assert.match(after({ at: '2026-10-16T00:00:00Z', states: { 'ex-a': 'open' }, tracks: ['story', 'fix'] }), /nothing new merged, live or checked/i);
});

// ---- the records of the project whose Chief of Staff serves this one ----

// a project served by another, with that one's own records, verified as anywhere: said(quote, items) records the owner's words there
function served(asks, beads) {
  const R = require('./lib/operator-records.js');
  const { goalProject, COS } = require('./testing/goal-fixture.js');
  const home = goalProject({ git: true });
  const edit = (root, change) => { const file = path.join(root, '.delivery', 'team', 'team.json'); const team = JSON.parse(fs.readFileSync(file, 'utf8')); change(team); fs.writeFileSync(file, JSON.stringify(team)); git(root, 'add', '--', '.delivery/team'); git(root, 'commit', '-q', '-m', 'team'); };
  edit(home.root, (t) => Object.assign(t, { project: 'house', prefix: 'house' }));
  const said = (quote, items, supersedes) => R.recordDecision({ projectRoot: home.root, supersedes, cite: home.say(quote), quote, statement: 'lending', scope: { beads: items, labels: [], initiatives: [] }, by: COS }).id;
  const make = () => {
    const w = world1(beads, asks(said));
    w.words = undefined;
    edit(w.root, (t) => Object.assign(t.roles.find((r) => r.id === 'chief-of-staff'), { retired: true, served_by: home.root }));
    git(w.root, 'push', '-q');
    return w;
  };
  return { home, said, R, w: make() };
}

test('product map: a record of the serving project about another item counts for an ask whose own item holds its quote word for word', () => {
  const { w } = served((said) => { const id = said(LEND, ['house-7']); return [ask('One', `ex-a; src=${id}; later=${id}`), ask('Cut', `ex-b; src=${id}; dropped=${said('leave the lending out of it for good now', ['house-7'])}`)]; },
    [bare('ex-a', { description: `Asked: "${LEND}"` }), bare('ex-b', { description: `Asked: "${LEND}", then: leave the lending out of it for good now` })]);
  assert.equal(run(w).ok, true);
  const c = command(w, 'check').out;
  assert.match(c, /"One": (dec-\S+) counts by its words, which ex-a holds; it was recorded for house-7\./);
  assert.doesNotMatch(c, /"One": its source|"One": \S+ is no word/);
  assert.match(stands(w, 'One').where, /^not started; put off by you, on your word of \d{4}-\d\d-\d\d \(dec-/);
  // taking an ask back still needs a record that names the item
  assert.match(c, /"Cut": \S+ does not take it back \(.*is not about ex-b/);
  assert.equal(stands(w, 'Cut').where, 'not started');
});

test('product map: a record of the serving project whose quote the ask\'s own item has with another word is named', () => {
  const { w } = served((said) => [ask('One', `ex-a; src=${said(LEND, ['house-7'])}`), ask('Short', `ex-b; src=${said('lend a title to a friend', ['house-7'])}`), ask('Same', `ex-c; src=${said(LEND, ['house-7'])}`)],
    [bare('ex-a', { description: `Asked: "${LEND.replace('friend', 'neighbour')}"` }), bare('ex-b', { description: `Asked: "${LEND}"` }), bare('ex-c', { description: `Asked: "${LEND}"` })]);
  run(w);
  const c = command(w, 'check');
  assert.equal(c.code, 1);
  for (const [x, id] of [['One', 'ex-a'], ['Short', 'ex-b']]) assert.match(c.out, new RegExp(`"${x}": its source dec-\\S+ does not name it: .*is not about ${id}: its scope has to name it`));
  assert.deepEqual(c.out.match(/"\w+": \S+ counts by its words/g).map((x) => x.split(':')[0]), ['"Same"']);
});

test('product map: a record of the serving project that does not verify, or in records that are damaged, counts for nothing', () => {
  const { w, home, R } = served((said) => [ask('One', `ex-a; src=${said(LEND, ['house-7'])}`)], [bare('ex-a', { description: LEND })]);
  w.words = (root, id) => (root === home.root ? { ok: false, error: 'it was changed after it was written' } : R.verifyRecord(root, id));
  let c = command(w, 'check').out;
  assert.match(c, /"One": its source \S+ does not hold \(\S+ does not verify \(it was changed after it was written\)/);
  assert.doesNotMatch(c, /counts by its words/);
  // a peer's words are not the owner's
  w.words = (root, id) => { const v = R.verifyRecord(root, id); return root === home.root ? { ...v, chain: v.chain.map((h) => (h.kind === 'input' ? { ...h, source: 'peer' } : h)) } : v; };
  assert.match(command(w, 'check').out, /"One": its source \S+ does not hold \(\S+ rests on a peer message/);
  w.words = undefined;
  assert.match(command(w, 'check').out, /counts by its words/);
  const dir = path.join(require('./lib/operator-log.js').opDir(home.root), 'records');
  const [file] = fs.readdirSync(dir).filter((f) => f.startsWith('chief-of-staff'));
  const at = path.join(dir, file);
  const text = fs.readFileSync(at, 'utf8');
  assert.ok(text.includes('"lending"'));
  fs.writeFileSync(at, text.replace('"lending"', '"lent"'));
  c = command(w, 'check').out;
  assert.match(c, /"One": \S+ was not checked: .*could not be read/);
  assert.doesNotMatch(c, /counts by its words/);
});

test('product map: a second record of the serving project with the asking words cuts nothing', () => {
  let second;
  const { w } = served((said) => { const id = said(LEND, ['house-7']); second = said(LEND, ['ex-a']); return [ask('One', `ex-a; src=${id}`)]; }, [bare('ex-a', { description: LEND })]);
  cutOn(w, 'ex-a', second);
  run(w);
  assert.match(stands(w, 'One').where, /cut, and not on your word/);
  assert.match(command(w, 'check').out, /it holds the same words as dec-\S+, which it was asked with/);
});

test('product map: an ask whose record of the serving project was replaced since is not settled away', () => {
  const { w, said } = served((say) => [ask('One', `ex-a; src=${say(LEND, ['house-7'])}`), ask('Two', 'ex-b')], [bare('ex-a'), bare('ex-b')]);
  run(w);
  const first = 'dec-chief-of-staff-000001';
  drop(w, 'One');
  assert.match(command(w, 'settle', 'ex-a').out, new RegExp(`ex-a rests on ${first}: it leaves only with proof`));
  const second = said(LEND, ['house-7'], first);
  let r = command(w, 'settle', 'ex-a');
  assert.deepEqual([r.code, /rests on dec-\S+: it leaves only with proof/.test(r.out)], [1, true], r.out);
  // nor when that one was replaced by other words
  said('lend whatever I own to the people next door', ['house-7'], second);
  r = command(w, 'settle', 'ex-a');
  assert.equal(r.code, 1, r.out);
  assert.match(command(w, 'check').out, /ex-a Item ex-a: its row was taken out/);
});

test('product map: an ask whose record of this project was replaced since is not settled away', () => {
  const w = world1(['ex-a', 'ex-b', 'ex-c'].map((id) => bare(id)), [ask('Replaced', 'ex-a; src=dec-owner-000501'), ask('Taken back', 'ex-b; src=dec-owner-000502'), ask('A teammate', 'ex-c; src=dec-owner-000503')]);
  const plain = recorded({ 'dec-owner-000501': [LEND, 'ex-a'], 'dec-owner-000502': [LEND, 'ex-b'], 'dec-owner-000503': [LEND, 'ex-c'] });
  const notes = {};
  w.words = (root, id) => {
    const v = plain(root, id);
    if (id === 'dec-owner-000503') v.chain[1].source = 'peer';
    return v.ok ? { ...v, notes: notes[id] || [] } : v;
  };
  run(w);
  for (const [n, how] of [[1, 'superseded'], [2, 'revoked'], [3, 'superseded']]) notes[`dec-owner-00050${n}`] = [`dec-owner-00050${n} was ${how} by dec-owner-000509 at 2026-10-12T08:00:00Z`];
  for (const x of ['Replaced', 'Taken back', 'A teammate']) drop(w, x);
  assert.match(command(w, 'settle', 'ex-a').out, /ex-a rests on dec-owner-000501: it leaves only with proof/);
  // one that the owner took back, and one that never was their word, hold nothing, replaced or not
  assert.equal(command(w, 'settle', 'ex-b').code, 0);
  assert.equal(command(w, 'settle', 'ex-c').code, 0);
});

test('product map: a short answer recorded again in the place of the one an ask rests on cuts nothing', () => {
  const w = world1([bare('ex-d')], [ask('Short', 'ex-d; src=dec-owner-000504')]);
  const plain = recorded({ 'dec-owner-000504': ['yes please', 'ex-d', { input: 'in-9', statement: 'lend' }], 'dec-owner-000505': ['yes please', 'ex-d', { input: 'in-9', statement: 'the same, written better' }] });
  let notes = [];
  w.words = (root, id) => { const v = plain(root, id); return v.ok && id === 'dec-owner-000504' ? { ...v, notes } : v; };
  cutOn(w, 'ex-d', 'dec-owner-000505');
  run(w);
  assert.match(stands(w, 'Short').where, /cut, and not on your word/);
  notes = ['dec-owner-000504 was superseded by dec-owner-000505 at 2026-10-12T08:00:00Z'];
  run(w);
  assert.match(stands(w, 'Short').where, /cut, and not on your word/);
});

// ---- through the commands themselves ----

const PLAN = require('./plan.js');
const planBrief = async (w) => {
  const r = await PLAN.main(['brief'], { who: { ...who(w), roleId: 'chief-of-staff', instance: 'chief-of-staff', actor: 'dev@pc/chief-of-staff' }, bd: w.bd, now: NOW, gh: () => '[]', building: { live: [], bd: () => ({ list: () => [] }), roster: () => ({}) } });
  assert.equal(r.code, 0, r.out);
  return askedLine(r.out.split('\n'));
};

test('product map: an ask that is only merged and taken out by hand is named by check, and counted in the brief as gone', async () => {
  const w = asksWorld([ask('Lend to a friend', 'ex-a'), ask('Search by smell', 'ex-b')], [bare('ex-a'), bare('ex-b')]);
  set(w, 'ex-a', { ...mergedAt('2026-10-15T06:00:00Z'), criteria: ['a customer lends one'] }, 'merged');
  assert.equal(command(w, 'apply').code, 0);
  pull(w);
  assert.match(stands(w, 'Lend to a friend').where, /^merged/);
  assert.doesNotMatch(command(w, 'check').out, /was taken out/);
  const before = await planBrief(w);
  assert.match(before, /^You asked, not working yet: 2\. /);
  assert.doesNotMatch(before, /Gone from the page/);
  drop(w, 'Lend to a friend');
  // the next run of the tool changes nothing of it
  for (let i = 0; i < 2; i++) {
    const c = command(w, 'check');
    assert.equal(c.code, 1);
    assert.match(c.out, /ex-a Item ex-a: its row was taken out of "You asked, not working yet" with no proof that it works: put it back/);
    assert.doesNotMatch(c.out, /ex-b Item ex-b: its row/);
    assert.match(await planBrief(w), /^You asked, not working yet: 2\. .*Gone from the page with no proof: Item ex-a\./);
    assert.equal(command(w, 'apply').code, 0);
    pull(w);
  }
});

test('product map: an ask that stands under what is planned too is named until it stands in one place, whatever apply does', () => {
  const PLANNED = '\n## What is planned\n\n| Area | Feature | Where it stands |\n|---|---|---|\n| shelf | Lending | next | <!-- items: ex-a -->\n| shelf | Smells | next | <!-- items: ex-b -->\n';
  const twice = (w, words) => new RegExp(`"${words}": it stands under what is planned too \\(line \\d+\\): leave it in one of the two`).test(command(w, 'check').out);
  const w = asksWorld([ask('Lend to a friend', 'ex-a'), ask('Search by smell', 'ex-b')], [bare('ex-a'), bare('ex-b')]);
  elsewhere(w, (t) => `${t}${PLANNED}`);
  pull(w);
  for (let i = 0; i < 3; i++) {
    assert.deepEqual([command(w, 'check').code, twice(w, 'Lend to a friend'), twice(w, 'Search by smell')], [1, true, true], `after ${i} runs of apply`);
    assert.equal(command(w, 'apply').code, 0);
    pull(w);
  }
  for (const words of ['Lending', 'Smells', 'Lend to a friend', 'Search by smell']) assert.ok(cells(onMain(w), words), `${words} is where it was`);
  // the copy under what is planned goes from one, the ask's own row from the other
  drop(w, 'Lending');
  assert.deepEqual([twice(w, 'Lend to a friend'), twice(w, 'Search by smell')], [false, true]);
  drop(w, 'Search by smell');
  const c = command(w, 'check').out;
  assert.doesNotMatch(c, /it stands under what is planned too/);
  // which is no way out for an ask
  assert.match(c, /ex-b Item ex-b: its row was taken out/);
});

test('product map: checked only for what was looked at, and a test run is counted', () => {
  const beads = ['ex-l', 'ex-t'].map((id) => bare(id));
  const w = asksWorld([], beads, row('Looked', 'planned', '', '', 'ex-l'), row('Tested', 'planned', '', '', 'ex-t'));
  verify(w, 'ex-l'); live(w, 'ex-t'); pass(w, 'ex-t', 1, { command: 'npm test' }); set(w, 'ex-t', {}, 'verified');
  run(w);
  assert.deepEqual([shows(w, 'Looked').state, shows(w, 'Looked').proof], ['checked', 'ex-l, 1 of 1 criteria']);
  assert.deepEqual([shows(w, 'Tested').state, shows(w, 'Tested').proof], ['tests only', 'ex-t, 1 of 1 criteria, 1 by tests only']);
});

test('product map: what is built with no pass stands apart until it has one', () => {
  const w = one(['Lend', 'planned', '', '', 'ex-a']);
  marked(w, 'ex-a', 'merged', 'deployed');
  run(w);
  const under = () => onMain(w).split('## Built, and nobody has checked it')[1].split('## Later')[0];
  assert.match(under(), /\| Lend \| live \|/);
  assert.equal(run(w).changed, undefined);
  set(w, 'ex-a', {}, 'verified'); seen(w); run(w);
  assert.doesNotMatch(under(), /Lend/);
  assert.equal(shows(w, 'Lend').state, 'checked');
});

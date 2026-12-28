// scripts/capabilities.test.js — the map by capability (lib/capabilities.js, lib/code-names.js, map.js capabilities,
// impact --by-capability, relations), on a made-up shop: what the product does, what a change touches of it, in order,
// and always what was not seen. Run with: node scripts/testing/run-tests.js scripts/capabilities.test.js
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const M = require('./map.js');
const C = require('./lib/codemap.js');
const F = require('./lib/features.js');
const N = require('./lib/code-names.js');

// spelled so that this repository's own link check skips the made-up shop's code
const REQ = ['req', 'uire'].join('');
const REG = 'shop/.delivery/features.json';

const CAPS = () => ({
  features: [{ id: 'old', name: 'Old', anchors: ['shop/src/pay/pay.js'] }],
  draft: 'not confirmed yet',
  capabilities: [
    { id: 'pay', area: 'buy', name: 'You pay for a basket', anchors: ['shop/src/pay/**', 'shop/src/both.js'], tests: ['shop/test/pay.test.js'] },
    { id: 'refund', area: 'buy', name: 'You get your money back', anchors: ['shop/src/refund.js', 'shop/src/both.js'], tests: ['shop/test/refund.test.js'] },
    { id: 'report', area: 'run', name: 'You see what was sold', anchors: ['shop/src/report.js', 'shop/skills/report/**'], tests: ['shop/test/report.test.js'] },
    { id: 'print', area: 'run', name: 'You print a receipt', anchors: ['shop/src/print.js'], tests: ['shop/test/print.test.js'] },
  ],
  shared: { anchors: ['shop/src/lib/**', 'shop/roles/clerk.md'], tests: ['shop/test/money.test.js'] },
  proving: { anchors: ['shop/test/run-all.js'], tests: [] },
  none: ['shop/.claude-plugin/plugin.json', 'shop/README.md', 'shop/.delivery/**'],
});
const MONEY = [`const R = ${REQ}('./rates.js');`, '// the smallest coin', 'const COIN = 1;', '', 'function round(x) {', '  return Math.round(x / COIN) * COIN;', '}',
  '', 'function show(x) {', '  return `£${x}`;', '}', '', 'function total(xs) {', '  return round(xs.reduce((a, b) => a + b, 0));', '}', '', 'module.exports = { round, show, total };', ''].join('\n');
const FILES = () => ({
  'shop/.claude-plugin/plugin.json': '{"name":"shop"}',
  [REG]: JSON.stringify(CAPS(), null, 2),
  'shop/README.md': '# Shop\n',
  'shop/src/lib/money.js': MONEY,
  'shop/src/lib/rates.js': 'module.exports = { vat: 20 };\n',
  'shop/src/lib/log.js': `const { show } = ${REQ}('./money.js');\nmodule.exports = { log: (x) => show(x) };\n`,
  'shop/src/pay/pay.js': `const M = ${REQ}('../lib/money.js');\nmodule.exports = { pay: (xs) => M.total(xs) };\n`,
  'shop/src/both.js': 'module.exports = { x: 1 };\n',
  'shop/src/refund.js': `const { round } = ${REQ}('./lib/money.js');\nmodule.exports = { refund: (x) => -round(x) };\n`,
  'shop/src/report.js': `const { show } = ${REQ}('./lib/money.js');\nconst P = ${REQ}('./pay/pay.js');\nmodule.exports = { report: () => show(P.pay([1])) };\n`,
  'shop/src/print.js': `const L = ${REQ}('./lib/log.js');\nmodule.exports = { print: () => L.log(1) };\n`,
  'shop/skills/report/SKILL.md': '# Report\nRun `node ${CLAUDE_PLUGIN_ROOT}/src/report.js`.\n',
  'shop/roles/clerk.md': '# Clerk\nYou may run `src/pay/pay.js` and `src/refund.js` and nothing else, on every day of the week.\n',
  'shop/test/pay.test.js': `${REQ}('../src/pay/pay.js');\n`,
  'shop/test/refund.test.js': `${REQ}('../src/refund.js');\n${REQ}('../src/pay/pay.js');\n`,
  'shop/test/report.test.js': `${REQ}('../src/report.js');\n`,
  'shop/test/print.test.js': "const run = (f) => f; run('print.js');\n",
  'shop/test/money.test.js': `${REQ}('../src/lib/money.js');\n`,
  'shop/test/run-all.js': '',
  'elsewhere/notes.js': '',
});

function repo(files = FILES()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-fx-'));
  const g = (...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: dir, encoding: 'utf8' }).trim();
  g('init', '-q', '-b', 'main');
  // a null body removes the file; a function edits what is there
  const commit = (change) => {
    for (const [p, body] of Object.entries(change)) {
      const f = path.join(dir, p);
      if (body === null) { fs.rmSync(f); continue; }
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, typeof body === 'function' ? body(fs.readFileSync(f, 'utf8')) : body);
    }
    g('add', '-A'); g('commit', '-q', '--allow-empty', '-m', 'x');
    return g('rev-parse', 'HEAD');
  };
  const base = commit(files);
  return { dir, g, base, commit };
}
const run = (dir, ...args) => { let out = ''; const code = M.main([...args, '--repo', dir], { write: (s) => { out += s; } }); return { code, out }; };
const json = (dir, ...args) => JSON.parse(run(dir, ...args, '--json').out);
const touch = (fx, change) => { const head = fx.commit(change); return { head, ...json(fx.dir, 'impact', '--by-capability', '--diff', fx.base, head) }; };
const ids = (l) => l.map((x) => x.id);
const withReg = (f) => { const r = CAPS(); f(r); return JSON.stringify(r, null, 2); };

test('capabilities: what the product does, its files and tests, and everything the list leaves out', () => {
  const fx = repo();
  const s = json(fx.dir, 'capabilities');
  assert.equal(s.sha, fx.base, 'the commit is named');
  assert.equal(s.draft, 'not confirmed yet');
  assert.deepEqual(s.capabilities.map((c) => [c.id, c.files.length, c.tests.length]), [['pay', 2, 1], ['refund', 2, 1], ['report', 2, 1], ['print', 1, 1]]);
  assert.deepEqual(s.several, [{ file: 'shop/src/both.js', capabilities: ['pay', 'refund'] }]);
  assert.deepEqual([s.unclaimed, s.dead, s.problems, s.ok], [[], [], [], true]);
  assert.equal(s.counts.outside, 1, 'a file beside the product is not the list\'s to claim');
  // a test another capability lists uses this one's file; a test that only names a script uses it
  assert.deepEqual(s.capabilities[0].otherTests, ['shop/test/refund.test.js']);
  assert.deepEqual(s.capabilities.flatMap((c) => c.idleTests), []);
  assert.equal(run(fx.dir, 'capabilities', '--check').code, 0);
  assert.match(run(fx.dir, 'capabilities').out, /DRAFT: not confirmed yet/);

  fx.commit({ 'shop/src/new.js': '', 'shop/test/print.test.js': '// nothing of the printer\n' });
  let bad = run(fx.dir, 'capabilities', '--check');
  assert.equal(bad.code, 1);
  assert.match(bad.out, /Files nobody claims \(1\):\n {2}shop\/src\/new\.js/);
  assert.match(bad.out, /Listed tests that use none of their capability's files \(1\):\n {2}print: shop\/test\/print\.test\.js/);
  assert.equal(run(fx.dir, 'capabilities').code, 0, 'without --check it is information');
  // a file that moves leaves a pattern that matches nothing
  fx.commit({ 'shop/src/new.js': null, 'shop/src/refund.js': null });
  bad = run(fx.dir, 'capabilities', '--check');
  assert.deepEqual([bad.code, /Patterns that match nothing \(1\):\n {2}refund: shop\/src\/refund\.js/.test(bad.out), /nobody claims \(0\)/.test(bad.out)], [1, true, true]);
  // the list itself
  const fy = repo({ ...FILES(), [REG]: withReg((r) => { r.capabilities.push({ id: 'pay', name: 'again', anchors: ['shop/src/**'] }, { name: 'no id' }, { id: 'odd', name: 'Odd', anchors: 'shop/src/print.js', tests: { a: 1 } }); }) });
  const p = json(fy.dir, 'capabilities').problems;
  assert.deepEqual([p.length, run(fy.dir, 'capabilities', '--check').code], [3, 1]);
  assert.match(p.join('\n'), /two capabilities are called pay[\s\S]*no id[\s\S]*odd: tests is not a list/);
});

test('a product without a list is told so, never that nothing is affected', () => {
  const without = JSON.stringify({ features: CAPS().features });
  for (const [reg, why] of [[without, /names no capabilities/], [JSON.stringify({ capabilities: [] }), /names no capabilities/], [null, /there is no \.delivery\/features\.json/], ['{', /cannot be read/]]) {
    const files = FILES(); if (reg === null) delete files[REG]; else files[REG] = reg;
    const fx = repo(files);
    fx.commit({ 'shop/src/refund.js': 'x\n' });
    for (const args of [['capabilities'], ['relations'], ['impact', '--by-capability', 'shop/src/refund.js'], ['impact', '--by-capability', '--diff', fx.base]]) {
      const r = run(fx.dir, ...args);
      assert.equal(r.code, 1, args.join(' '));
      assert.match(r.out, why);
      assert.match(r.out, /no list of capabilities[\s\S]*not "nothing affected"/);
      assert.equal(json(fx.dir, ...args).error, 'no-capabilities');
    }
  }
  // the first change that brings the list is read with it, and says so
  const fx = repo({ ...FILES(), [REG]: without });
  const r = touch(fx, { [REG]: JSON.stringify(CAPS()), 'shop/src/refund.js': (t) => t.replace('-round', '- round') });
  assert.deepEqual([ids(r.changed), /the base has none/.test(r.register)], [['refund'], true]);
  // a list from outside the commit
  const list = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-reg-')), 'list.json');
  fs.writeFileSync(list, JSON.stringify({ ...CAPS(), root: 'shop/' }));
  const o = json(fx.dir, 'impact', '--by-capability', 'src/print.js', '--at', fx.base, '--register', list);
  assert.deepEqual([ids(o.changed), o.register], [['print'], list]);
  assert.match(run(fx.dir, 'capabilities', '--register', `${list}.gone`).out, /cannot read/);
});

test('impact by capability: the certain, the possible and what was not seen, in order, each with its files', () => {
  const fx = repo();
  const head = fx.commit({
    'shop/src/pay/pay.js': (t) => t.replace('M.total(xs)', 'M.total(xs) + 0'),
    'shop/test/pay.test.js': (t) => `${t}//\n`,
    'shop/test/print.test.js': (t) => `${t}//\n`,
    'shop/roles/clerk.md': (t) => t.replace('src/refund.js', 'src/refund.js now'),
    'shop/src/lib/rates.js': 'module.exports = { vat: 21 };\n',
    'shop/test/run-all.js': '//\n',
    'shop/src/lost.js': '',
    'shop/README.md': '# The shop\n',
    'elsewhere/notes.js': '//\n',
  });
  const args = ['impact', '--by-capability', '--diff', fx.base, head];
  const { code, out } = run(fx.dir, ...args);
  assert.equal(code, 0);
  assert.match(out, new RegExp(`^Impact by capability at ${head} against ${fx.base}: at least 1 of 4 capabilities changed, 1 more may rest on it, 0 more share data or a file with it, by 9 files\n`));
  const heads = ['CERTAIN:', '1. Changed (1)', '2. Only its tests changed (1)', '3. Named by the changed words of a shared brief', '4. Shared ground changed (1)', '5. The proving tools changed (1)', 'POSSIBLE:', '6. Uses it, one step (1)', '7. Uses it through shared ground, not followed further (0): none', '8. Shares data with it, no call between them (0): none', '9. In the same file, not changed itself (0): none', '10. Not seen'];
  const at = heads.map((h) => out.indexOf(h));
  assert.ok(at.every((x, i) => x >= 0 && (!i || x > at[i - 1])), out);
  // it closes with what it never reads, how often it was right, and that an empty answer is no all-clear
  const [never, measured, nothing] = out.trimEnd().split('\n').slice(-3);
  assert.match(never, /never read: sessions, hooks and programs/);
  assert.match(measured, /not tuned on.*34 of 35.*58 of 73.*44 of 116/);
  assert.match(nothing, /names nothing never means that nothing is affected/);
  const r = json(fx.dir, ...args);
  assert.deepEqual(r.changed, [{ id: 'pay', name: 'You pay for a basket', files: ['shop/src/pay/pay.js'], functions: {}, unsure: [], tests: ['shop/test/pay.test.js'] }]);
  assert.deepEqual([ids(r.testsChanged), r.shared, r.proving, r.notSeen.unclaimed, r.notSeen.documents, r.notSeen.outside], [['print'], ['shop/src/lib/rates.js'], ['shop/test/run-all.js'], ['shop/src/lost.js'], ['shop/README.md'], ['elsewhere/notes.js']]);
  assert.deepEqual([r.tests.whole, r.tests.files.length], [true, 5], 'the proving tools changed: the whole suite');
  // no changed file is left out of the answer
  for (const f of C.git(fx.dir, ['diff', '--name-only', fx.base, head]).trim().split('\n')) assert.ok(out.includes(f), `${f} is nowhere in the answer`);
  // every tier is printed, also when it is empty, and asked from a folder inside the repository the answer is the same
  const none = run(fx.dir, 'impact', '--by-capability', '--diff', head, head).out;
  assert.match(none, /0 of 4[\s\S]*1\. Changed \(0\): none[\s\S]*5\. The proving tools changed \(0\): none[\s\S]*6\. Uses it, one step \(0\): none[\s\S]*8\. Shares data with it[^\n]*\(0\): none\n9\. In the same file[^\n]*\(0\): none\n[\s\S]*10\. Not seen\n {3}files nobody claims: 0\n[\s\S]*never read/);
  assert.equal(run(path.join(fx.dir, 'shop', 'src'), ...args).out, out);
});

test('impact by capability: whose a file is, when it goes, is shared by two, or is no behaviour at all', () => {
  // a file of two capabilities names both; documents, the version and the list name none
  assert.deepEqual(ids(touch(repo(), { 'shop/src/both.js': '//\n' }).changed), ['pay', 'refund']);
  const quiet = touch(repo(), { 'shop/README.md': 'pay.js\n', 'shop/.claude-plugin/plugin.json': '{"name":"shop","version":"2"}' });
  assert.deepEqual([quiet.changed, quiet.testsChanged, quiet.named, quiet.restsOn, quiet.atLeast, quiet.notSeen.documents.length, quiet.tests.files], [[], [], [], [], false, 2, []]);
  // tests alone are not a change of behaviour
  const t = touch(repo(), { 'shop/test/refund.test.js': '//\n' });
  assert.deepEqual([ids(t.changed), ids(t.testsChanged), t.tests.files], [[], ['refund'], ['shop/test/refund.test.js']]);
  // a deleted file counts where it stood, also when the change takes it off the list, and who used it is named
  const gone = touch(repo(), { 'shop/src/pay/pay.js': null, [REG]: withReg((r) => { r.capabilities.shift(); }) });
  assert.deepEqual([ids(gone.changed), ids(gone.restsOn), gone.notSeen.unclaimed], [['pay'], ['report'], []]);
  // a change cannot take a file out of its own answer
  const hidden = touch(repo(), { 'shop/src/refund.js': '//\n', [REG]: withReg((r) => { r.capabilities[1].anchors = ['shop/src/both.js']; r.none.push('shop/src/refund.js'); }) });
  assert.deepEqual(ids(hidden.changed), ['refund']);
  // a new file is claimed by the list that comes with it; a new file nobody claims makes the count a least one
  const added = touch(repo(), { 'shop/src/gift.js': '', 'shop/src/x.js': '', [REG]: withReg((r) => { r.capabilities.push({ id: 'gift', name: 'You give a card', anchors: ['shop/src/gift.js'] }); }) });
  assert.deepEqual([ids(added.changed), added.atLeast, added.notSeen.unclaimed, added.capabilities], [['gift'], true, ['shop/src/x.js'], 5]);
  // a test beside the code is the capability's test
  const beside = touch(repo(), { 'shop/src/pay/card.test.js': '' });
  assert.deepEqual([ids(beside.changed), ids(beside.testsChanged)], [[], ['pay']]);
});

test('impact by capability of paths and of a story: files not written yet, and paths that fit several', () => {
  const fx = repo();
  const story = path.join(fx.dir, 'story.md');
  fs.writeFileSync(story, '# S\n\n## Files and modules\n\n| File | Action |\n|---|---|\n| `src/refund.js` | change |\n| `shop/src/pay/card.js` | create |\n| `shop/src/tax.js` | create |\n| `shop/src/print.js` | read only |\n');
  const r = json(fx.dir, 'impact', '--by-capability', '--story', story);
  assert.deepEqual([r.base, ids(r.changed), r.notSeen.planned, r.notSeen.unclaimed], [null, ['pay', 'refund'], ['shop/src/pay/card.js', 'shop/src/tax.js'], ['shop/src/tax.js']]);
  const p = json(fx.dir, 'impact', '--by-capability', './src/lib/money.js', 'shop/roles/clerk.md');
  assert.deepEqual([p.shared, ids(p.restsOn)], [['shop/src/lib/money.js'], ['pay', 'refund', 'report', 'print']], 'no diff: by file');
  assert.deepEqual([p.notSeen.readWhole, p.notSeen.briefsNamingNothing], [['shop/src/lib/money.js'], ['shop/roles/clerk.md']]);
  fx.commit({ 'elsewhere/src/refund.js': '' });
  assert.deepEqual(json(fx.dir, 'impact', '--by-capability', 'src/refund.js').notSeen.ambiguous, [{ path: 'src/refund.js', candidates: ['elsewhere/src/refund.js', 'shop/src/refund.js'] }]);
  for (const bad of [['impact', '--by-capability'], ['features', '--by-capability'], ['impact', '--check', 'x'], ['blind', '--register', 'x'], ['capabilities', '--register']]) assert.equal(run(fx.dir, ...bad).code, 2, bad.join(' '));
  assert.equal(run(fx.dir, 'impact', '--by-capability', '--diff', 'nowhere').code, 1);
});

test('rests on it: by function, one step, and by the whole file where the function cannot be told', () => {
  const MON = 'shop/src/lib/money.js';
  const rest = (change, files = FILES()) => { const r = touch(repo(files), { [MON]: change }); return { ids: ids(r.restsOn), by: r.restsOn.flatMap((x) => x.by), whole: r.notSeen.readWhole, users: r.notSeen.sharedUsers }; };
  // show changed: report uses it, pay (total) and refund (round) do not; print uses it through the log, which is shared
  // ground: that is said, and apart
  const show = rest((t) => t.replace('£', '€'));
  assert.deepEqual(show.ids, ['report', 'print']);
  assert.deepEqual(show.by, [{ file: MON, names: ['show'], user: 'shop/src/report.js', fn: null, line: 1 },
    { file: 'shop/src/lib/log.js', names: ['log'], user: 'shop/src/print.js', fn: null, line: 1, through: MON }]);
  const text = (() => { const fx = repo(); const h = fx.commit({ [MON]: (t) => t.replace('£', '€') }); return run(fx.dir, 'impact', '--by-capability', '--diff', fx.base, h).out; })();
  assert.match(text, /6\. Uses it, one step \(1\)\n {3}report:[^\n]*\n[^\n]*report\.js:1\n7\. Uses it through shared ground, not followed further \(1\)\n {3}print:[^\n]*\n[^\n]*it uses shop\/src\/lib\/money\.js\n/);
  assert.deepEqual([show.whole, show.users], [[], ['shop/src/lib/log.js']]);
  // round changed: total calls it, so pay rests on it too; a constant reaches both the same way
  assert.deepEqual(rest((t) => t.replace('Math.round', 'Math.floor')).ids, ['pay', 'refund']);
  assert.deepEqual(rest((t) => t.replace('COIN = 1', 'COIN = 5')).ids, ['pay', 'refund']);
  // a comment changes no function; a name taken off the list, or standing for another, does
  assert.deepEqual(rest((t) => t.replace('smallest', 'least').replace('  return `£', '  // in pounds\n  return `£')).ids, []);
  assert.deepEqual(rest((t) => t.replace('round, show, total }', 'round, total }')).ids, ['report', 'print']);
  assert.deepEqual(rest((t) => t.replace('show, total }', 'show: round, total }')).ids, ['report', 'print']);
  assert.deepEqual(rest((t) => t.replace(/function show[\s\S]*?\n\}\n/, '').replace('show, ', '')).ids, ['report', 'print'], 'a function taken out');
  // a loose line changes the function it names
  assert.deepEqual(rest((t) => t.replace('module.exports', 'round.exact = true;\nmodule.exports')).ids, ['pay', 'refund']);
  // a file whose brackets do not come out even: the whole file
  for (const odd of [(t) => `${t}/* never closed\n`, (t) => `${t}function later() {\n`, (t) => t.replace('module.exports = { round, show, total };', 'module.exports = make();')]) {
    const r = rest(odd);
    assert.deepEqual([r.ids, r.whole], [['pay', 'refund', 'report', 'print'], [MON]]);
    assert.ok(r.by.every((b) => b.names === null || b.through));
  }
  // a user that passes the module on whole, reads it by a name made at run time, or takes a name not seen in the list
  for (const use of ['f(M)', 'M[k]', '({ ...M })', 'M.later()', '{ const x = M; }']) assert.deepEqual(rest((t) => t.replace('£', '€'), { ...FILES(), 'shop/src/pay/pay.js': `const M = ${REQ}('../lib/money.js');\nM.total; ${use};\n` }).ids, ['pay', 'report', 'print'], use);
  // the file's own users are capabilities, not their tests
  assert.equal(show.by.some((b) => /test/.test(b.user)), false);
  // the tests of what rests on it are asked, and those of the shared ground
  assert.deepEqual(touch(repo(), { [MON]: (t) => t.replace('£', '€') }).tests.files, ['shop/test/money.test.js', 'shop/test/print.test.js', 'shop/test/report.test.js']);
});

test('a shared brief names only the commands and skills its changed words hold', () => {
  const brief = (f) => { const r = touch(repo(), { 'shop/roles/clerk.md': f }); return [r.named.map((x) => [x.id, x.by[0].words]), r.notSeen.briefsNamingNothing.length, ids(r.changed)]; };
  // one long line names pay.js and refund.js; the word changed beside them is neither
  assert.deepEqual(brief((t) => t.replace('every day', 'any day')), [[], 1, []]);
  assert.deepEqual(brief((t) => t.replace('`src/refund.js`', '`src/print.js`')), [[['refund', ['src/refund.js']], ['print', ['src/print.js']]], 0, []]);
  assert.deepEqual(brief((t) => t.replace('nothing else', '/shop:report')), [[['report', ['/shop:report']]], 0, []]);
  // a longer name that ends the same is another file
  assert.deepEqual(brief((t) => t.replace('nothing else', 'reprint.js')), [[], 1, []]);
  // removed whole, every word of it changed
  assert.deepEqual(brief(null)[0].map((x) => x[0]), ['pay', 'refund']);
});

const TS = () => ({
  '.delivery/features.json': JSON.stringify({ features: [{ id: 'app', name: 'App', anchors: ['src/app.ts'] }], capabilities: [
    { id: 'app', name: 'You see the rooms', anchors: ['src/app.ts'], tests: ['test/app.test.ts'] },
    { id: 'rooms', name: 'Rooms are kept', anchors: ['src/rooms.ts', 'src/view.tsx'], tests: ['test/rooms.test.ts'] },
    { id: 'store', name: 'Kept on disk', anchors: ['src/store.ts'] }], none: ['.delivery/**'] }),
  'src/app.ts': "import { list, type Room } from './rooms.js';\nimport V from './view.js';\nexport const app = (r: Room) => [list(r), V];\n",
  'src/rooms.ts': "import * as S from './store.js';\nexport interface Room { name: string }\nexport function list(r: Room) {\n  return S.read()! / 2;\n}\nexport function drop() {\n  return 1;\n}\n",
  'src/view.tsx': 'export default function View() {\n  return 1;\n}\n',
  'src/store.ts': 'export const read = () => 4;\nexport const write = () => 5;\n',
  'test/app.test.ts': "import { list } from '../src/rooms.js';\n",
  'test/rooms.test.ts': "import { list } from '../src/rooms.js';\n",
});

test('TypeScript: ./x.js stands for x.ts, here and in no gate', () => {
  const fx = repo(TS());
  const s = json(fx.dir, 'capabilities');
  assert.deepEqual(s.capabilities.map((c) => [c.id, c.idleTests, c.otherTests]), [['app', ['test/app.test.ts'], []], ['rooms', [], ['test/app.test.ts']], ['store', [], []]]);
  const rest = (change) => touch(repo(TS()), change).restsOn.flatMap((x) => x.by.map((b) => [x.id, b.names]));
  assert.deepEqual(rest({ 'src/rooms.ts': (t) => t.replace('/ 2', '/ 3') }), [['app', ['list']]]);
  assert.deepEqual(rest({ 'src/rooms.ts': (t) => t.replace('return 1', 'return 2') }), []);
  assert.deepEqual(rest({ 'src/rooms.ts': (t) => t.replace('name: string', 'name: number') }), [['app', ['list', 'Room']]]);
  assert.deepEqual(rest({ 'src/view.tsx': (t) => t.replace('1', '2') }), [['app', ['default']]]);
  assert.deepEqual([rest({ 'src/store.ts': (t) => t.replace('4', '6') }), rest({ 'src/store.ts': (t) => t.replace('5', '6') })], [[['rooms', ['read']]], []]);
  // the map the gates read, and the old answer, see what they saw
  assert.deepEqual([...C.buildMap(fx.dir, 'HEAD').edges].filter(([f]) => f.startsWith('src/')).flatMap(([, e]) => e), []);
  assert.deepEqual(json(fx.dir, 'impact', 'src/rooms.ts').reached, []);
});

test('the list changes no answer the gates read', () => {
  // a workflow names the register, which now names nearly every file
  const wf = { '.github/workflows/ci.yml': 'name: ci\non: push\nenv:\n  LIST: shop/.delivery/features.json\n' };
  const old = JSON.stringify({ features: CAPS().features }, null, 2);
  const answers = [old, JSON.stringify(CAPS(), null, 2)].map((reg) => {
    const map = C.buildMap(repo({ ...FILES(), ...wf, [REG]: reg }).dir, 'HEAD');
    const feats = F.featuresOf(map);
    return map.files.map((f) => F.impact(map, feats, [f]).reached.map((x) => [x.id, x.hops, x.via]));
  });
  assert.deepEqual(answers[1], answers[0]);
  assert.ok(answers[0].flat().some((x) => x[0] === 'ci:ci' && x[1] === 2), 'the old key is still a tie');
});

test('relations: which capability rests on which, one step, with file and line', () => {
  const fx = repo();
  const r = json(fx.dir, 'relations');
  assert.deepEqual(r.ties, [{ id: 'report', on: 'pay', by: [{ from: 'shop/src/report.js', line: 2, to: 'shop/src/pay/pay.js', kind: 'require' }] }]);
  assert.deepEqual([r.sha, r.mutual, r.shared.map((x) => [x.file, x.capabilities])], [fx.base, [], [['shop/src/lib/money.js', ['pay', 'refund', 'report']], ['shop/src/lib/log.js', ['print']]]]);
  fx.commit({ 'shop/src/pay/pay.js': (t) => `${t}${REQ}('../report.js');\n` });
  const { out } = run(fx.dir, 'relations');
  assert.match(out, /report rests on pay\n[\s\S]*On each other: pay and report\n[\s\S]*Not seen: never read/);
});

test('reading the shape of code: strings, templates and expressions hide nothing and invent nothing', () => {
  const src = ['#!/usr/bin/env node', "const a = /[/'\"`]/.test('x') ? 4 / 2 : `\nfunction no() {}\n${b('}')}`;", 'function b(x) { return /}/ && x; }', '/*', 'function no2() {}', '*/',
    'const { c, d: e } = b, f = 2;', 'class G { m() { return this.b; } }', "'use strict';", 'if (require.main === module) { b(); }', 'module.exports = { a, bee: b, G, m(x) { return f; } };', ''].join('\n');
  const an = N.analyse(src);
  assert.deepEqual(an.regions.map((r) => [r.kind, r.names.join()]), [['decl', 'a'], ['decl', 'b'], ['decl', 'c,d,e,f'], ['decl', 'G'], ['none', ''], ['none', ''], ['exports', '']]);
  assert.deepEqual([...an.exports.keys()], ['a', 'bee', 'G', 'm']);
  assert.equal(N.mask(src).code.length, src.length);
  // a change of b reaches a (it calls b inside a template), bee and m through c, d, e, f; not G, whose `this.b` is a property
  const line = src.split('\n').findIndex((l) => l.startsWith('function b')) + 1;
  const cu = N.changedUnits(an, an, { before: [[line, line]], after: [] });
  assert.deepEqual([cu.units.map((u) => u.name), [...cu.exported]], [['b'], ['a', 'bee', 'm']]);
  const use = (code, spec = './m.js') => { const m = N.usersIn(N.analyse(code), (x) => x === spec); return m && [...m].map(([u, names]) => [u.name, names && [...names]]); };
  assert.deepEqual(use(`// ${REQ}('./m.js').no\nconst x = ${REQ}('./m.js').yes;\nconst { p, q: z } = ${REQ}('./m.js');\nfunction f() { return x + z; }\nfunction g() { return p; }\nfunction h() { return 1; }\n`), [['f', ['yes', 'q']], ['g', ['p']]]);
  assert.equal(use(`${REQ}('./other.js');`), null);
  // brought in inside a long function, a module is seen by its other helpers; spread is read by its property
  const pad = Array.from({ length: 60 }, (_, i) => `  // ${i}`).join('\n');
  assert.deepEqual(use(`function big(o) {\n  const L = o.l || ${REQ}('./m.js');\n  const one = () => L.a();\n  const two = () => 1;\n${pad}\n  return { ...L.b(), one, two };\n}\n`), [['big', ['b']], ['big:one', ['a']]]);
});

// one file, several capabilities: a till that also gives offers and prints
const TILL = [`const { show } = ${REQ}('./lib/money.js');`, '', 'const price = (x) => x + 1;', '', 'function offer(x) {', '  return price(x) - 1;', '}', '', 'function ring(x) {', '  return show(x);', '}', '',
  'function slip(x) {', '  return ring(x);', '}', '', 'function main(cmd) {', "  if (cmd === 'offer') {", '    return offer(1);', '  }', "  if (cmd === 'ring') {", '    return 2;', '  }', '  return 0;', '}', '',
  'module.exports = { offer, ring, slip, main };', ''].join('\n');
const SEVERAL = (more = {}, change = () => {}) => ({
  ...FILES(), 'shop/src/till.js': TILL, 'shop/src/web.js': `const T = ${REQ}('./till.js');\nfunction a() { return T.offer(1); }\nfunction b() { return T.ring(1); }\nmodule.exports = { a, b };\n`,
  [REG]: withReg((r) => {
    r.capabilities[0].anchors.push('shop/src/till.js');
    r.capabilities.push({ id: 'offers', name: 'You get an offer', anchors: ['shop/src/till.js#offer, main:offer', 'shop/src/web.js#a'] }, { id: 'web', name: 'You buy from home', anchors: ['shop/src/web.js'] });
    r.capabilities[3].anchors.push('shop/src/till.js#slip');
    change(r);
  }), ...more,
});

test('a file of several capabilities: a change names whose function it changed, and who uses that function', () => {
  const till = (change, files = SEVERAL()) => { const r = touch(repo(files), { 'shop/src/till.js': change }); return { c: r.changed.map((x) => [x.id, x.functions['shop/src/till.js']]), r: r.restsOn.map((x) => [x.id, x.by.map((b) => [b.user, b.fn])]), n: r.notSeen }; };
  const T = 'shop/src/till.js'; const W = 'shop/src/web.js';
  // a function somebody names is theirs alone; the rest of the file is whose the file is. The use by another function
  // of its own file counts, and so does that by one function of a file that others share
  assert.deepEqual(till((t) => t.replace('price(x) - 1', 'price(x) - 2')), { ...till((t) => t.replace('price(x) - 1', 'price(x) - 3')), c: [['offers', ['offer']]], r: [] });
  const ring = till((t) => t.replace('show(x)', 'show(x + 1)'));
  assert.deepEqual([ring.c, ring.r], [[['pay', ['ring']]], [['print', [[T, 'slip']]], ['web', [[W, 'b']]]]]);
  // a private function changed is a change of the exported one that calls it, for whoever uses that
  const price = till((t) => t.replace('x + 1', 'x + 2'));
  assert.deepEqual([price.c, price.r], [[['pay', ['price']]], [['offers', [[T, 'offer'], [W, 'a']]]]]);
  // a command of a script is a part of its main
  assert.deepEqual([till((t) => t.replace('return offer(1)', 'return offer(2)')).c, till((t) => t.replace('return 2;', 'return 3;')).c], [[['offers', ['main:offer']]], [['pay', ['main:ring']]]]);
  // who calls main may call any of its commands; a helper inside a long function belongs with the function, is changed
  // with it, and one helper is used by another
  const by = { 'shop/src/web.js': `const T = ${REQ}('./till.js');\nfunction b() { return T.main('ring'); }\nmodule.exports = { b };\n` };
  assert.deepEqual(till((t) => t.replace('return 2;', 'return 3;'), SEVERAL(by, (r) => { r.capabilities[4].anchors.pop(); })).r, [['web', [[W, 'b']]]]);
  const pad = Array.from({ length: 60 }, (_, i) => `  // ${i}`).join('\n');
  const long = { 'shop/src/till.js': `${TILL}\nfunction day(x) {\n  const twice = x * 2;\n  const early = () => x + 1;\n  const late = () => early() + twice;\n${pad}\n  return late();\n}\n` };
  const day = (l) => till((t) => t.replace('=> x + 1;\n  const late', '=> x + 2;\n  const late'), SEVERAL(long, (r) => { r.capabilities[4].anchors.push(...l); }));
  assert.deepEqual([day([`${T}#day`]).c, day([`${T}#day`]).r], [[['offers', ['day:early']]], []], 'the helper is of who claims the function');
  assert.deepEqual([day([`${T}#day:late`]).c, day([`${T}#day:late`]).r], [[['pay', ['day:early']]], [['offers', [[T, 'day:late']]]]]);
  assert.deepEqual(till((t) => t.replace('x * 2', 'x * 3'), SEVERAL(long, (r) => { r.capabilities[4].anchors.push(`${T}#day:late`); })).r, [], 'a value is not a function that somebody uses');
  // only a comment: nobody's behaviour, and said. What the file brings in, from the same place: its users change by themselves
  const quiet = till((t) => t.replace('function ring', '// rings\nfunction ring'));
  assert.deepEqual([quiet.c, quiet.r, quiet.n.commentsOnly], [[], [], [T]]);
  assert.deepEqual(till((t) => t.replace('{ show }', '{ show, round }')).r, []);
  assert.deepEqual(till((t) => t.replace('./lib/money.js', './lib/log.js')).r.map((x) => x[0]), ['print', 'web'], 'the same name from elsewhere is another function');
  // read whole, it is all of theirs, and the answer says which it could not tell
  const r = touch(repo(SEVERAL()), { [T]: (t) => `${t}/* never closed\n` });
  assert.deepEqual([ids(r.changed), r.changed.map((x) => x.unsure.length)], [['pay', 'print', 'offers'], [1, 1, 1]]);
  // a new function is the head's to claim
  const fx = repo(SEVERAL());
  const list = JSON.parse(SEVERAL()[REG]); list.capabilities[1].anchors.push(`${T}#back`);
  assert.deepEqual(ids(touch(fx, { [T]: (t) => t.replace('module.exports', 'function back() {\n  return 1;\n}\n\nmodule.exports'), [REG]: JSON.stringify(list) }).changed), ['refund']);
});

test('claims by function are checked: one that names nothing, and a rest nobody claims', () => {
  assert.equal(run(repo(SEVERAL()).dir, 'capabilities', '--check').code, 0);
  const s = json(repo(SEVERAL({}, (r) => { r.capabilities[0].anchors.pop(); r.capabilities[1].anchors.push('shop/src/till.js#gone, sli*'); })).dir, 'capabilities');
  assert.deepEqual([s.dead.map((d) => d.pattern), s.unclaimed, s.ok], [['shop/src/till.js#gone'], ['shop/src/till.js (only functions of it are claimed)'], false]);
  // on shared ground the rest is shared
  const g = json(repo(SEVERAL({}, (r) => { r.capabilities[0].anchors.pop(); r.shared.anchors.push('shop/src/till.js'); })).dir, 'capabilities');
  assert.deepEqual([g.unclaimed, g.ok], [[], true]);
  const r = touch(repo(SEVERAL({}, (x) => { x.capabilities[0].anchors.pop(); x.shared.anchors.push('shop/src/till.js'); })), { 'shop/src/till.js': (t) => t.replace('show(x)', 'show(x + 1)') });
  assert.deepEqual([ids(r.changed), r.shared], [[], ['shop/src/till.js']]);
  // relations too are told by function: web uses pay's ring, offers uses pay's price
  const ties = json(repo(SEVERAL()).dir, 'relations').ties.filter((t) => t.by.some((b) => b.to === 'shop/src/till.js')).map((t) => [t.id, t.on]);
  assert.deepEqual(ties, [['web', 'pay']]);
});

test('a class and a server of named tools: each method and each tool is its own', () => {
  const files = { ...TS(),
    'src/store.ts': 'export class Store {\n  #all = [];\n  constructor(x: number) {\n    this.#all.push(x);\n  }\n  read() {\n    return this.#deep() + 1;\n  }\n  write() {\n    return 5;\n  }\n  #deep() {\n    return 6;\n  }\n}\n',
    'src/rooms.ts': "import { type Store } from './store.js';\nexport function list(s: Store) {\n  return s.read();\n}\n",
    'src/app.ts': "import { type Store } from './store.js';\nexport const save = (s: Store) => s.write();\n",
    'src/tools.ts': "export function build(server: any) {\n  const one = () => 1;\n  server.registerTool('list_rooms', {}, () => {\n    return one();\n  });\n  server.registerTool('mark_day', {}, () => {\n    return 2;\n  });\n}\n",
    '.delivery/features.json': TS()['.delivery/features.json'].replace('"id":"app","name":"You see the rooms","anchors":["src/app.ts"', '"id":"day","name":"Days","anchors":["src/tools.ts#mark_day"]},{"id":"app","name":"You see the rooms","anchors":["src/tools.ts","src/app.ts"') };
  const go = (change) => { const r = touch(repo(files), change); return [ids(r.changed), ids(r.restsOn)]; };
  assert.deepEqual(go({ 'src/store.ts': (t) => t.replace('return 6', 'return 7') }), [['store'], ['rooms']], 'a private method, through the one that calls it');
  assert.deepEqual(go({ 'src/store.ts': (t) => t.replace('return 5', 'return 7') }), [['store'], ['app']]);
  assert.deepEqual(go({ 'src/tools.ts': (t) => t.replace('return 2', 'return 3') }), [['day'], []]);
  assert.deepEqual(go({ 'src/tools.ts': (t) => t.replace('return one()', 'return one() + 1') }), [['app'], []]);
});

test('a file that declares or starts services names what runs in them, or says it cannot', () => {
  const compose = 'services:\n  db:\n    image: a-database\n  till:\n    command: ["node", "dist/pay/pay.js"]\n    volumes:\n      - ./x:/x\n  back:\n    command: node src/refund.js   # no more\nvolumes:\n  x: {}\n';
  const files = () => ({ ...FILES(), 'shop/src/report.sh': 'echo report\n', 'compose.yaml': compose, 'src/pay/pay.ts': 'export {};\n', 'src/refund.js': '',
    '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'pay', name: 'Pay', anchors: ['src/pay/**'] }, { id: 'refund', name: 'Refund', anchors: ['src/refund.js'] }, { id: 'run', name: 'It runs', anchors: ['compose.yaml', 'update.sh', 'shop/**'] }], none: ['.delivery/**', 'elsewhere/**'] }),
    'update.sh': '# docker compose restart till back\ndocker compose up -d --no-deps \\\n  back >log\n' });
  const go = (change) => { const r = touch(repo(files()), change); return [r.restsOn.map((x) => [x.id, x.by[0].service]), r.notSeen.services]; };
  assert.deepEqual(go({ 'compose.yaml': (t) => t.replace('./x:/x', './y:/x') }), [[['pay', 'till'], ['refund', 'back']], ['compose.yaml: what runs in db']]);
  assert.deepEqual(go({ 'update.sh': (t) => t.replace('-d ', '') }), [[['refund', 'back']], []]);
  assert.deepEqual(go({ 'update.sh': 'docker compose restart\n' })[0].length, 2, 'no service named: all of them');
  assert.deepEqual(go({ 'compose.yaml': null, 'update.sh': 'docker compose up\n' })[1].filter((x) => x.startsWith('update.sh')), ['update.sh: starts services, and there is no compose file to tell which']);
  assert.deepEqual(go({ 'shop/src/report.sh': 'docker compose ps\n' }), [[], []]);
});

test('taking a capability out: what is left without a user, what is still used and by whom, and who breaks', () => {
  const files = { ...FILES(), 'shop/src/pay/card.js': 'module.exports = { card: 1 };\n', 'shop/src/pay/pay.js': `const M = ${REQ}('../lib/money.js');\nconst C = ${REQ}('./card.js');\nmodule.exports = { pay: (xs) => M.total(xs) + C.card };\n`,
    'shop/src/lib/ink.js': 'function mix() {\n  return 1;\n}\n\nfunction ink() {\n  return mix();\n}\n\nfunction paper() {\n  return 2;\n}\n\nmodule.exports = { ink, paper };\n',
    'shop/src/print.js': `const L = ${REQ}('./lib/log.js');\nconst I = ${REQ}('./lib/ink.js');\nmodule.exports = { print: () => L.log(I.ink()) };\n`,
    'shop/README.md': '# Shop\nSee `src/print.js`.\n' };
  const fx = repo(files);
  const p = json(fx.dir, 'retire', '--by-capability', 'print');
  assert.deepEqual([p.sha, p.stillUsed, p.restsOn], [fx.base, [], []]);
  assert.deepEqual(p.orphans.map((x) => [x.file, x.test, x.documents.map((d) => `${d.file}:${d.line}`)]), [['shop/src/print.js', false, ['shop/README.md:2']], ['shop/test/print.test.js', true, []]]);
  // ink and, behind it, mix are used by nothing else; paper is not its: nobody uses it with or without print
  assert.deepEqual(p.ground.map((x) => [x.file, x.functions.map((u) => `${u.name}:${u.line}`), x.whole]), [['shop/src/lib/log.js', ['(all)'], true], ['shop/src/lib/ink.js', ['mix:1', 'ink:5'], false]].filter((x) => x[1][0] !== '(all)'));
  // pay is used by report, and by a test of refund; card, which pay uses, stays with it; both.js is shared
  const y = json(fx.dir, 'retire', '--by-capability', 'pay');
  assert.deepEqual(y.stillUsed.map((x) => [x.file, x.users.map((u) => [u.file, u.line, Boolean(u.stays)])]), [['shop/src/pay/card.js', [['shop/src/pay/pay.js', 2, true]]], ['shop/src/pay/pay.js', [['shop/roles/clerk.md', 2, false], ['shop/src/report.js', 2, false], ['shop/test/refund.test.js', 2, false]]]].map(([f, u]) => [f, u]));
  assert.deepEqual([y.shared.map((x) => [x.file, x.with]), ids(y.restsOn)], [[['shop/src/both.js', ['refund']]], ['report']]);
  const { out } = run(fx.dir, 'retire', '--by-capability', 'pay');
  assert.match(out, /^Taking out pay at [0-9a-f]{40}: You pay[\s\S]*2\. Only its own, but still used \(2\)\n[\s\S]*<- [^\n]*shop\/src\/report\.js:2[\s\S]*6\. Not seen\n[\s\S]*never read: sessions[\s\S]*Nothing is deleted/);
  // a file that is loaded by a name in a string is still used
  const q = json(repo({ ...files, 'shop/src/refund.js': `const lib = (n) => ${REQ}('./' + n);\nmodule.exports = { r: () => lib('print.js') };\n` }).dir, 'retire', '--by-capability', 'print');
  assert.deepEqual(q.stillUsed.map((x) => [x.file, x.users.map((u) => [u.file, u.line, u.kind])]), [['shop/src/print.js', [['shop/src/refund.js', 2, 'name']]]]);
  // a TypeScript program is started under the name it is built to
  const ts = repo({ '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'web', name: 'Web', anchors: ['src/web/main.ts'] }, { id: 'ops', name: 'Runs', anchors: ['compose.yaml'] }], none: ['.delivery/**'] }),
    'src/web/main.ts': 'export {};\n', 'compose.yaml': 'services:\n  web:\n    command: ["node", "dist/web/main.js"]\n' }).dir;
  assert.deepEqual(json(ts, 'retire', '--by-capability', 'web').stillUsed.map((x) => [x.file, x.users.map((u) => `${u.file}:${u.line}`)]), [['src/web/main.ts', ['compose.yaml:3']]]);
  assert.deepEqual(json(ts, 'capabilities').orphans.files, []);
  // a method is used by whoever calls it on an object of that file
  const c = json(repo({ '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'keep', name: 'Kept', anchors: ['src/store.ts#Store.read'] }, { id: 'see', name: 'Seen', anchors: ['src/store.ts', 'src/see.ts'] }], none: ['.delivery/**'] }),
    'src/store.ts': 'export class Store {\n  read() {\n    return 1;\n  }\n}\n', 'src/see.ts': "import { type Store } from './store.js';\nexport function see(s: Store) {\n  return s.read();\n}\n" }).dir, 'retire', '--by-capability', 'keep');
  assert.deepEqual(c.restsOn.map((x) => [x.id, x.by.map((b) => [b.file, b.fn, b.uses])]), [['see', [['src/see.ts', 'see', 'Store.read']]]]);
  // by function: what only it claims in a file it shares goes with it, and its users there are not users that stay
  const o = json(repo(SEVERAL()).dir, 'retire', '--by-capability', 'offers');
  assert.deepEqual([o.shared.map((x) => [x.file, x.functions]), ids(o.restsOn)], [[['shop/src/till.js', ['offer', 'main:offer']], ['shop/src/web.js', ['a']]], []]);
  // an unknown one, none, and a product without a list
  assert.deepEqual([run(fx.dir, 'retire', '--by-capability', 'gone').code, run(fx.dir, 'retire', '--by-capability').code, json(repo({ 'a.js': '' }).dir, 'retire', '--by-capability', 'x').error], [1, 2, 'no-capabilities']);
});

test('orphans today: code that no code, no test and no text uses or names, as information', () => {
  const files = { ...FILES(), 'shop/src/pay/odd.test.js': '', 'shop/src/lib/old.js': 'module.exports = {};\n', 'shop/src/lib/told.js': 'module.exports = {};\n', 'shop/roles/clerk.md': '# Clerk\nRun told.js, then `spare()`.\n',
    'shop/src/lib/money.js': MONEY.replace('module.exports = { round,', 'const spare = () => 1;\nconst idle = () => 2;\nconst inner = () => 3;\nconst uses = () => inner();\nmodule.exports = { spare, idle, inner, uses, round,'),
    'shop/test/money.test.js': `const M = ${REQ}('../src/lib/money.js');\nM.uses();\n` };
  const fx = repo(files);
  const s = json(fx.dir, 'capabilities');
  assert.deepEqual([s.orphans.files, s.orphans.functions], [['shop/src/both.js', 'shop/src/lib/old.js', 'shop/test/run-all.js'], [{ file: 'shop/src/lib/money.js', line: 18, name: 'idle' }]]);
  const r = run(fx.dir, 'capabilities', '--check');
  assert.equal(r.code, 0, 'information, no failure');
  assert.match(r.out, /orphans today[^\n]*\n {2}files \(3\):\n[\s\S]*shop\/src\/lib\/old\.js\n[\s\S]* {2}exported functions \(1\):\n {4}shop\/src\/lib\/money\.js:18 idle/);
});

// what one part writes and another reads, with no call between them: pay writes, the others read
const NOTE = 'shop/src/pay/note.js';
const DATA = (more = {}, change = () => {}) => ({
  ...FILES(),
  'shop/src/pay/book.js': `const path = ${REQ}('path');\nconst REL = path.join('.shop', 'book');\nconst fileOf = (root) => path.join(root, REL);\nmodule.exports = { fileOf };\n`,
  [NOTE]: [`const fs = ${REQ}('fs');`, `const B = ${REQ}('./book.js');`, "function sale(x) {\n  return JSON.stringify({ kind: 'sale', left: x });\n}", 'function gift(x) {\n  return JSON.stringify({ sent_at: x });\n}',
    'function loose(x) {\n  return { sent_by: x };\n}', 'function trim(x) {\n  return x.trim();\n}', 'const bookOf = (root) => B.fileOf(root);', 'function note(root, x) {\n  fs.appendFileSync(bookOf(root), trim(x));\n}', "function series(out, v) {\n  out.write('takings', v);\n}",
    "function row(db) {\n  db.run('INSERT INTO baskets (id) VALUES (1)');\n}", 'module.exports = { sale, gift, loose, note, series, row };', ''].join('\n'),
  'shop/src/sums.js': "function sums(rows) {\n  return rows.filter((r) => r.kind === 'sale');\n}\nmodule.exports = { sums };\n",
  'shop/src/when.js': 'function when(r) {\n  return [r.sent_at, r.sent_by];\n}\nmodule.exports = { when };\n',
  'shop/src/lib/open.js': `const fs = ${REQ}('fs');\nconst path = ${REQ}('path');\nconst open = (root) => fs.readFileSync(path.join(root, '.shop', 'book'));\nmodule.exports = { open };\n`,
  'shop/src/look.js': `const O = ${REQ}('./lib/open.js');\nfunction look(root) {\n  return O.open(root);\n}\nmodule.exports = { look };\n`,
  'shop/src/graph.js': "const Q = 'r._measurement == \"takings\"';\nfunction graph(db) {\n  return db.ask(Q);\n}\nmodule.exports = { graph };\n",
  'shop/src/count.js': "function count(db) {\n  return db.all('SELECT id FROM baskets');\n}\nmodule.exports = { count };\n",
  [REG]: withReg((r) => { for (const n of ['sums', 'when', 'look', 'graph', 'count']) r.capabilities.push({ id: n, name: n, anchors: [`shop/src/${n}.js`] }); change(r); }), ...more,
});

test('shares data: who reads what the changed functions write, by the name and both places, apart from the calls', () => {
  const go = (change, more, reg) => { const r = touch(repo(DATA(more, reg)), { [NOTE]: change }); return { r, s: r.sharesData.map((x) => [x.id, x.by.map((b) => [b.name, b.fn, b.userFn, ...(b.through ? [b.through] : [])])]) }; };
  const edit = (a, b) => go((t) => t.replace(a, b)).s;
  // a kind of record and a field: where their own line changed, in a function that keeps what it makes
  assert.deepEqual(edit("'sale', left: x", "'sale', left: x + 1"), [['sums', [['kind sale', 'sale', 'sums']]]]);
  assert.deepEqual(edit('sent_at: x', 'sent_at: x + 1'), [['when', [['field sent_at', 'gift', 'when']]]]);
  assert.deepEqual(edit('sent_by: x', 'sent_by: x + 1'), [], 'nothing is kept of it');
  assert.deepEqual(edit("  return JSON.stringify({ kind: 'sale'", "  x += 1;\n  return JSON.stringify({ kind: 'sale'"), [], 'another line of the function');
  // a folder: through the functions that say where it is, read by one that opens it for its caller; and a change of what
  // the writer uses in its own file is a change of what is written
  const book = [['look', [['folder .shop/book', 'note', 'look', 'open']]]];
  assert.deepEqual(edit('trim(x));', 'trim(x), 1);'), book);
  assert.deepEqual(edit('x.trim()', 'x.trim() + 1'), book);
  // a series named by a word in quotes, as another file asks for it by that name; a table of a database
  assert.deepEqual(edit("'takings', v", "'takings', v + 1"), [['graph', [['table takings', 'series', 'graph']]]]);
  assert.deepEqual(edit('VALUES (1)', 'VALUES (2)'), [['count', [['table baskets', 'row', 'count']]]]);
  // who writes the same reads nothing, and who is named by a call is not named again
  const same = { 'shop/src/count.js': "function count(db) {\n  return db.run('INSERT INTO baskets (id) VALUES (3)');\n}\nmodule.exports = { count };\n" };
  assert.deepEqual(go((t) => t.replace('VALUES (1)', 'VALUES (2)'), same).s, []);
  const calls = go((t) => t.replace('VALUES (1)', 'VALUES (2)'), { 'shop/src/count.js': `const P = ${REQ}('./pay/note.js');\nfunction count(db) {\n  P.row(db);\n  return db.all('SELECT id FROM baskets');\n}\nmodule.exports = { count };\n` });
  assert.deepEqual([ids(calls.r.restsOn), calls.s], [['count'], []]);
  // a new file writes all that it writes
  const fresh = touch(repo(DATA()), { 'shop/src/pay/more.js': "function more(db) {\n  db.run('INSERT INTO baskets (id) VALUES (9)');\n}\nmodule.exports = { more };\n" });
  assert.deepEqual(ids(fresh.sharesData), ['count']);
  // a name that half of all use tells nothing: it is counted, not followed
  const wide = Object.fromEntries(['sums', 'when', 'graph'].map((n) => [`shop/src/${n}.js`, `function ${n}(db) {\n  return db.all('SELECT id FROM baskets');\n}\nmodule.exports = { ${n} };\n`]));
  const w = go((t) => t.replace('VALUES (1)', 'VALUES (2)'), wide);
  assert.deepEqual([w.s, w.r.notSeen.wideData], [[], ['table baskets (5 capabilities)']]);
  // printed with the name and both places, after what uses it and before the rest of the file
  const fx = repo(DATA()); const head = fx.commit({ [NOTE]: (t) => t.replace('VALUES (1)', 'VALUES (2)') });
  assert.match(run(fx.dir, 'impact', '--by-capability', '--diff', fx.base, head).out, /7\. Uses it through[^\n]*\n8\. Shares data with it, no call between them \(1\)\n {3}count: count\n {6}table baskets: shop\/src\/pay\/note\.js:23 \(row\) writes, shop\/src\/count\.js:2 \(count\) reads\n9\. /);
});

test('a proving tool that the product uses at run time: its users rest on it, and the whole suite is asked as before', () => {
  const RUN = 'shop/test/run-all.js';
  const files = () => ({ ...FILES(), [RUN]: 'function all() {\n  return 1;\n}\nfunction one() {\n  return 2;\n}\nmodule.exports = { all, one };\n', 'shop/test/other.js': `${REQ}('./run-all.js').all();\n`,
    'shop/src/report.js': `function sealed() {\n  return ${REQ}('../test/run-all.js').all();\n}\nmodule.exports = { sealed };\n`,
    'shop/src/print.js': 'const RUNNER = /test\\/run-all\\.js/;\nfunction lane(cmd) {\n  return RUNNER.test(cmd);\n}\nmodule.exports = { lane };\n',
    [REG]: withReg((r) => { r.proving.anchors.push('shop/test/other.js'); }) });
  const go = (change) => { const r = touch(repo(files()), { [RUN]: change }); return [r.proving, r.tests.whole, r.restsOn.map((x) => [x.id, x.by.map((b) => [b.fn, b.proving])])]; };
  assert.deepEqual(go((t) => t.replace('return 1', 'return 3')), [[RUN], true, [['report', [['sealed', true]]], ['print', [['lane', true]]]]]);
  assert.deepEqual(go((t) => t.replace('return 2', 'return 3'))[2].map((x) => x[0]), ['print'], 'by function where it can be told');
  assert.deepEqual(go((t) => `// runs all\n${t}`)[2], [], 'a comment changes nobody');
});

test('in the same file: what a changed dispatcher runs, and what a run goes on to', () => {
  const T = 'shop/src/till.js';
  const go = (body, change, reg, more = {}) => { const r = touch(repo({ ...FILES(), [T]: body, ...more, [REG]: withReg((x) => { x.capabilities[0].anchors.push(T); reg(x); }) }), { [T]: change }); return [r.sameFile.map((x) => [x.id, x.by.map((b) => [b.why, b.fn, b.userFn])]), r]; };
  const claim = (...fns) => (r) => fns.forEach((fn, i) => r.capabilities[i + 1].anchors.push(`${T}#${fn}`));
  const MAIN = 'function take(x) {\n  return x;\n}\nfunction back(x) {\n  return x - 1;\n}\nfunction slip(x) {\n  return x + 1;\n}\nfunction main(x) {\n  slip(x);\n  take(x);\n  back(x);\n}\nmodule.exports = { main };\n';
  // main runs refund's function after the changed one, and print's before it
  const [then, r] = go(MAIN, (t) => t.replace('return x;', 'return x || 0;'), claim('back', 'slip'));
  assert.deepEqual(then, [['refund', [['then', 'take', 'back']]]]);
  assert.deepEqual([ids(r.restsOn), ids(r.changed)], [[], ['pay']]);
  assert.deepEqual(go(MAIN, (t) => t.replace('  slip(x);', '  slip(x + 1);'), claim('back', 'slip'))[0], [['refund', [['runs', 'main', 'back']]], ['report', [['runs', 'main', 'slip']]]]);
  // a hook that runs several gates is a dispatcher too; a function of a library that calls two others is none
  const HOOK = (tail) => `const a = () => 1;\nconst b = () => 2;\nconst c = () => 3;\nfunction pre(x) {\n  return a() + b() + c() + x;\n}\n${tail}`;
  const edit = (t) => t.replace('+ x', '+ x + 1'); const three = claim('a', 'b', 'c');
  assert.deepEqual(go(HOOK('pre(1);\n'), edit, three)[0].map((x) => [x[0], x[1][0][0]]), [['refund', 'runs'], ['report', 'runs'], ['print', 'runs']]);
  assert.deepEqual(go(HOOK('module.exports = { pre };\n'), edit, three)[0], []);
  // what the tools of one server share
  const SERVER = "function build(s) {\n  s.setUp(1);\n  s.registerTool('list', {}, () => {\n    return 1;\n  });\n  s.registerTool('mark', {}, () => {\n    return 2;\n  });\n}\nmodule.exports = { build };\n";
  assert.deepEqual(go(SERVER, (t) => t.replace('setUp(1)', 'setUp(2)'), claim('mark'))[0], [['refund', [['serves', 'build', 'mark']]]]);
  // a stub that starts a program by a path it puts together, whose gates are of several; a message that names it starts nothing
  const GATE = { 'shop/hooks/gate.js': `const G = ${REQ}('../src/lib/log.js');\nfunction shut() {\n  return G;\n}\nfunction main() {\n  return shut();\n}\nif (${REQ}.main === module) {\n  main();\n}\nmodule.exports = { main };\n` };
  const gate = (x) => { x.capabilities[0].anchors.push('shop/hooks/gate.js'); x.capabilities[1].anchors.push('shop/hooks/gate.js#shut'); x.capabilities[0].anchors.splice(2, 1); x.capabilities[2].anchors.push(T); };
  const STUB = (line) => `const path = ${REQ}('path');\nfunction stub(root, run) {\n  ${line}\n}\nmodule.exports = { stub };\n`;
  const start = (line) => go(STUB(line), (t) => t.replace('run(', 'run(1, '), gate)[0].map((x) => x[0]);
  assert.deepEqual(go(STUB("return run(path.join(root, 'hooks', 'gate.js'));"), (t) => t.replace('run(', 'run(1, '), gate, GATE)[0].filter((x) => x[0] === 'refund'), [['refund', [['starts', 'stub', 'shut']]]]);
  assert.deepEqual(go(STUB("return run('see gate.js for this');"), (t) => t.replace('run(', 'run(1, '), gate, GATE)[0], []);
  assert.deepEqual(start("return run(path.join(root, 'hooks', 'gate.js'));"), [], 'no such program here');
  // the lowest tier: who is named by a call is not named again
  const both = go(MAIN.replace('return x - 1', 'return take(x)'), (t) => t.replace('return x;', 'return x || 0;'), claim('back'))[1];
  assert.deepEqual([ids(both.restsOn), both.sameFile], [['refund'], []]);
});

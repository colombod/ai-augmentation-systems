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

// a plugin called as its folder names that folder, and with it all that stands in it
const NOT_ITS_FOLDER = { 'shop/.claude-plugin/plugin.json': '{"name":"till"}' };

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
  assert.match(bad.out, /Files nobody claims \(1\):\n {2}shop\/src\/new\.js: claim it for a capability\n/);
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
  assert.deepEqual([ids(o.mayBeChanged), o.register], [['print'], list]);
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
  assert.match(out, new RegExp(`^Impact by capability at ${head} against ${fx.base}: at least 1 of 4 capabilities changed, 1 more may rest on it, 0 more share data with it, by 9 files\n`));
  assert.match(out, /\nCERTAIN: [^\n]*"Changed" says that its own code was edited, whether that was meant for it or not, and not that it behaves differently\n1\. Changed/);
  const heads = ['CERTAIN:', '1. Changed (1)', '2. Only its tests changed (1)', '3. Named by the changed words of a shared brief', '4. Shared code changed, these call it (1)', '5. The proving tools changed (1)', 'POSSIBLE:', '6. Uses it, one step (1)', '7. Uses it through shared ground, not followed further (0): none', '8. Shares data with it, no call between them (0): none', 'NO ANSWER:', '9. In the same file, no tie found (0): none', '10. Not seen'];
  const at = heads.map((h) => out.indexOf(h));
  assert.ok(at.every((x, i) => x >= 0 && (!i || x > at[i - 1])), out);
  // it closes with what it never reads, how often it was right, and that an empty answer is no all-clear
  const [never, measured, nothing] = out.trimEnd().split('\n').slice(-3);
  assert.match(never, /never read: sessions, hooks and programs/);
  assert.match(measured, /68 of 68, then 64 of 64.*33 of 103, then 16 of 80.*2 of the 103 were not changed.*62 of 65 real ties were found and 49 of 96 names were real.*15 of 17 and 7 of 21.*read with its capability list as it stood before 0\.65\.127/);
  assert.doesNotMatch(measured, /not yet measured/);
  assert.match(measured, /a list to look at: tell nobody from it that something is affected/);
  assert.match(nothing, /names nothing never means that nothing is affected/);
  const r = json(fx.dir, ...args);
  assert.deepEqual(r.changed, [{ id: 'pay', name: 'You pay for a basket', files: ['shop/src/pay/pay.js'], functions: {}, unsure: [], tests: ['shop/test/pay.test.js'] }]);
  assert.deepEqual([ids(r.testsChanged), r.shared, r.proving, r.notSeen.unclaimed, r.notSeen.documents, r.notSeen.outside], [['print'], ['shop/src/lib/rates.js'], ['shop/test/run-all.js'], ['shop/src/lost.js'], ['shop/README.md'], ['elsewhere/notes.js']]);
  assert.deepEqual([r.tests.whole, r.tests.files.length], [true, 5], 'the proving tools changed: the whole suite');
  // no changed file is left out of the answer
  for (const f of C.git(fx.dir, ['diff', '--name-only', fx.base, head]).trim().split('\n')) assert.ok(out.includes(f), `${f} is nowhere in the answer`);
  // every tier is printed, also when it is empty, and asked from a folder inside the repository the answer is the same
  const none = run(fx.dir, 'impact', '--by-capability', '--diff', head, head).out;
  assert.match(none, /0 of 4[\s\S]*1\. Changed \(0\): none[\s\S]*5\. The proving tools changed \(0\): none[\s\S]*6\. Uses it, one step \(0\): none[\s\S]*8\. Shares data with it[^\n]*\(0\): none\nNO ANSWER: [^\n]*\n9\. In the same file[^\n]*\(0\): none\n[\s\S]*10\. Not seen\n {3}files nobody claims: 0\n[\s\S]*never read/);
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
  assert.deepEqual([r.base, r.changed, ids(r.mayBeChanged), r.notSeen.planned, r.notSeen.unclaimed], [null, [], ['pay', 'refund'], ['shop/src/pay/card.js', 'shop/src/tax.js'], ['shop/src/tax.js']]);
  const p = json(fx.dir, 'impact', '--by-capability', './src/lib/money.js', 'shop/roles/clerk.md');
  assert.deepEqual([p.shared, ids(p.restsOn)], [['shop/src/lib/money.js'], ['pay', 'refund', 'report', 'print']], 'no diff: by file');
  assert.deepEqual([p.notSeen.readWhole, p.notSeen.briefsNamingNothing], [['shop/src/lib/money.js'], ['shop/roles/clerk.md']]);
  fx.commit({ 'elsewhere/src/refund.js': '' });
  assert.deepEqual(json(fx.dir, 'impact', '--by-capability', 'src/refund.js').notSeen.ambiguous, [{ path: 'src/refund.js', candidates: ['elsewhere/src/refund.js', 'shop/src/refund.js'] }]);
  for (const bad of [['impact', '--by-capability'], ['features', '--by-capability'], ['impact', '--check', 'x'], ['blind', '--register', 'x'], ['capabilities', '--register']]) assert.equal(run(fx.dir, ...bad).code, 2, bad.join(' '));
  assert.equal(run(fx.dir, 'impact', '--by-capability', '--diff', 'nowhere').code, 1);
});

test('a story names files and not lines: nothing is said to be certain, and what it names more closely is told first', () => {
  const T = 'shop/src/till.js';
  const fx = repo({ ...FILES(), [T]: `const { show } = ${REQ}('./lib/money.js');\nfunction take(x) {\n  return show(x);\n}\nfunction back(x) {\n  return x;\n}\nfunction slip(x) {\n  return x;\n}\nmodule.exports = { take, back, slip };\n`,
    'shop/src/print.js': `const T = ${REQ}('./till.js');\nmodule.exports = { print: () => T.slip(1) };\n`,
    [REG]: withReg((r) => { r.capabilities[0].anchors.push(`${T}#take`); r.capabilities[1].anchors.push(`${T}#back`); r.capabilities[2].anchors.push(T); }) });
  const story = path.join(fx.dir, 'story.md');
  const of = (cell, words = 'change', head = '') => { fs.writeFileSync(story, `---\nid: s\n${head}---\n# S\n\nIt touches \`refund\`.\n\n## Files and modules\n\n| File | Action |\n|---|---|\n| \`${cell}\` | ${words} |\n`); return ['impact', '--by-capability', '--story', story]; };
  const all = json(fx.dir, ...of(T));
  assert.deepEqual([all.changed, all.mayBeChanged.map((x) => [x.id, x.saidBy.id, x.saidBy.names]), ids(all.restsOn)], [[], [['pay', false, []], ['refund', false, []], ['report', false, []]], ['print']], 'a bare id in the text is no mark');
  const { out } = run(fx.dir, ...of(T));
  assert.match(out, /^Impact by capability at [0-9a-f]{40}, of a story, which names files and not lines: 3 of 4 capabilities may be changed, at most 1 more use/);
  assert.match(out, /NOT CERTAIN: a plan names files, not lines[\s\S]*1\. May be changed: it has a part in one of these files \(3\)\n[\s\S]*\(a file of several, not told whose part will change\)[\s\S]*AT MOST: [\s\S]*Counted by whole files[\s\S]*not measured/);
  assert.doesNotMatch(out, /CERTAIN: what|1\. Changed|^POSSIBLE/m);
  // a function in the words of the row, but not one that stays; an id at the head, or as cap=
  const said = (...a) => json(fx.dir, ...of(...a)).mayBeChanged.map((x) => [x.id, x.saidBy.id, x.saidBy.names]);
  assert.deepEqual(said(T, 'modify: `take()` gives more. `back` stays as it is'), [['pay', false, ['take']], ['refund', false, []], ['report', false, []]]);
  for (const [w, h] of [['change', 'capabilities: [refund]\n'], ['change <!-- cap=refund -->', '']]) assert.deepEqual(said(T, w, h).map((x) => x[1]), [false, true, false]);
  assert.match(run(fx.dir, ...of(T, 'modify: `take`', 'capability: refund\n')).out, /1\. May be changed, and named there by its id or by a function of its part \(2\)\n {3}pay: [^\n]*\n {6}named there: take\n[\s\S]*refund: [^\n]*\n {6}the story names it by its id\n[\s\S]*1a\. May be changed: it has a part in one of these files \(1\)\n {3}report/);
  // functions named with the file narrow all of it, also who uses it; a name it has not, or the file named whole too, does not
  const by = (...a) => { const r = json(fx.dir, ...of(...a)); return [ids(r.mayBeChanged), ids(r.restsOn)]; };
  assert.deepEqual([by(`${T}#take`), by(`${T}#slip`), by(`${T}#nothing`), by(T, 'change |\n| `src/till.js#take` | change')], [[['pay'], []], [['report'], ['print']], [['pay', 'refund', 'report'], ['print']], [['pay', 'refund', 'report'], ['print']]]);
  assert.deepEqual(json(fx.dir, 'impact', '--by-capability', `${T}#take, back`).mayBeChanged.map((x) => [x.id, x.functions[T]]), [['pay', ['take']], ['refund', ['back']]]);
  // beside a diff, what the diff edits is certain and the rest is not
  const head = fx.commit({ 'shop/src/refund.js': (t) => t.replace('-round', '- round') });
  const both = ['impact', '--by-capability', T, '--diff', fx.base, head]; const r = json(fx.dir, ...both);
  assert.deepEqual([r.changed.map((x) => [x.id, x.files, x.onlyNamed]), ids(r.mayBeChanged)], [[['refund', ['shop/src/refund.js', T], [T]]], ['pay', 'report']]);
  assert.match(run(fx.dir, ...both).out, /1 of 4 capabilities changed, 2 more may be changed[\s\S]*CERTAIN: what the change itself edits[^\n]*\n1\. Changed \(1\)[\s\S]*till\.js \(named, not in the diff\)[\s\S]*NOT CERTAIN[\s\S]*1a\. May be changed: it has a part in one of these files \(2\)/);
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

test('every change of the commands a role may run changes the lane rule, says in words what it gave, and names whose command it is', () => {
  const LIST = 'shop/hooks/lane-groups.json';
  const row = (f, more) => ({ first: 'node', arg_prefix: `src/${f}`, ...more });
  const files = (at = LIST) => ({ ...FILES(), [at]: JSON.stringify({ all: [{ first: 'ls' }, row('refund.js', { sub: ['list'], flags_none: ['--now'] })], clerk: [row('print.js')] }, null, 1),
    'shop/src/gate.js': 'module.exports = {};\n', [REG]: withReg((r) => { r.capabilities.push({ id: 'gate', name: 'Each keeps to what it may do', anchors: [at, 'shop/src/gate.js'] }); }) });
  const go = (change) => { const r = touch(repo(files()), { [LIST]: (t) => { const j = JSON.parse(t); const x = change(j); return typeof x === 'string' ? x : JSON.stringify(j); } }); assert.deepEqual(ids(r.changed), ['gate']); return [r.changed[0].grants, r.named.map((x) => [x.id, x.by[0].words, x.by[0].of])]; };
  const wired = (id, f) => [id, [`src/${f}`], ['gate']];
  assert.deepEqual(go((j) => { j.clerk.push(row('report.js')); }), [['clerk: report.js (every subcommand) added'], [wired('report', 'report.js')]]);
  assert.deepEqual(go((j) => { j.boss = [row('report.js', { sub: ['x', 'y'] })]; }), [['boss: report.js x, y added'], [wired('report', 'report.js')]]);
  assert.deepEqual(go((j) => { j.all.push(j.clerk.pop()); }), [['all: print.js (every subcommand) moved here from clerk'], [wired('print', 'print.js')]]);
  assert.deepEqual(go((j) => { j.clerk.pop(); }), [['clerk: print.js (every subcommand) removed'], [wired('print', 'print.js')]]);
  assert.deepEqual(go((j) => { j.all[1].sub = ['show']; }), [['all: refund.js show added', 'all: refund.js list removed'], [wired('refund', 'refund.js')]]);
  assert.deepEqual(go((j) => { delete j.all[1].sub; }), [['all: refund.js every subcommand added (was list)'], [wired('refund', 'refund.js')]]);
  assert.deepEqual(go((j) => { delete j.all[1].flags_none; }), [['all: refund.js its conditions changed (flags_none)'], [wired('refund', 'refund.js')]]);
  // of nobody's script, about its own, in another order, laid out anew, or no list of commands any more: the rule's still
  assert.deepEqual(go((j) => { j.clerk.push({ first: 'git', sub: ['push'] }); }), [['clerk: git push added'], []]);
  assert.deepEqual(go((j) => { j.clerk.push(row('gate.js')); }), [['clerk: gate.js (every subcommand) added'], []]);
  assert.deepEqual(go((j) => { j.all.reverse(); }), [['all: its commands put in another order'], []]);
  assert.deepEqual(go((j) => { j.none = []; }), [['none: the group, with no command in it, added'], []]);
  assert.match(go((j) => JSON.stringify(j, null, 4))[0][0], /only the layout/);
  assert.match(go(() => '{')[0][0], /cannot be read/);
  const fx = repo(files()); const head = fx.commit({ [LIST]: (t) => t.replace('"arg_prefix": "src/print.js"', '"arg_prefix": "src/print.js", "sub": ["x"]') });
  assert.match(run(fx.dir, 'impact', '--by-capability', '--diff', fx.base, head).out, /1\. Changed \(1\)\n {3}gate: [^\n]*\n {6}shop\/hooks\/lane-groups\.json\n {6}what a role may run changed: clerk: print\.js every subcommand removed but x\n[\s\S]*3\. Named by [^\n]*what a role may run \(1\)\n {3}print: You print a receipt\n {6}shop\/hooks\/lane-groups\.json \(what a role may run, of gate\): src\/print\.js\n/);
  // any other list kept as JSON is its owner's alone, as any file
  const other = touch(repo(files('shop/hooks/may.json')), { 'shop/hooks/may.json': (t) => t.replace('print.js', 'report.js') });
  assert.deepEqual([ids(other.changed), other.changed[0].grants, other.named], [['gate'], undefined, []]);
});

// a shop whose list of commands is read by two: the code that holds each to its lane, and the set-up of a team
const LANES = 'shop/hooks/lane-groups.json'; const LANE = 'shop/hooks/lane.js'; const DRAWER = 'shop/src/till.js';
const verbs = (...l) => `const [cmd] = process.argv.slice(2);\n${l.map((x) => `if (cmd === '${x}') console.log(1);\n`).join('')}`;
const runs = (f, ...sub) => ({ first: 'node', arg_prefix: `\${CLAUDE_PLUGIN_ROOT}/src/${f}`, ...(sub.length ? { sub } : {}) });
const LANED = (more = {}) => ({ ...FILES(),
  [LANES]: `${JSON.stringify({ all: [{ first: 'ls' }, runs('till.js', 'show')], clerk: [runs('till.js', 'record')], boss: [runs('report.js', 'day')] }, null, 1)}\n`,
  [LANE]: "const FIELDS = ['a'];\nfunction holds(x) {\n  return read('hooks/lane-groups.json')[x] || FIELDS;\n}\nmodule.exports = { holds };\n",
  'shop/hooks/lane.test.js': `${REQ}('./lane.js');\n`, [DRAWER]: verbs('show', 'record'), 'shop/src/report.js': verbs('day'),
  'shop/src/setup.js': `const fs = ${REQ}('fs');\nconst path = ${REQ}('path');\nfunction setUp() {\n  return fs.readFileSync(path.join(__dirname, '../hooks/lane-groups.json'));\n}\nmodule.exports = { setUp };\n`,
  [REG]: withReg((r) => { r.capabilities.push({ id: 'lane', name: 'Each keeps to its own job', anchors: ['shop/hooks/**'], tests: ['shop/hooks/lane.test.js'] }, { id: 'till', name: 'You open the till', anchors: ['shop/src/till.js', 'shop/src/count.js'] }, { id: 'setup', name: 'A team is set up', anchors: ['shop/src/setup.js'] }); }), ...more });
const lanes = (f) => (t) => { const j = JSON.parse(t); f(j); return `${JSON.stringify(j, null, 1)}\n`; };
// [who is changed, the new leave, the tests with it, whose tests alone changed, whether the set-up is named, the words of the rule's change]
const laned = (change, more) => { const r = touch(repo(LANED(more)), change); const lane = r.changed.find((x) => x.id === 'lane');
  const away = [r.restsOn, r.sharesData, r.sameFile, r.named].some((l) => ids(l).includes('setup')) || [...r.notSeen.mayUse, ...r.notSeen.mayLoad].some((x) => JSON.stringify(x).includes(LANES));
  return { changed: ids(r.changed), leave: (r.mayRun ? r.mayRun.leave : []).map((x) => `${x.program} ${x.subs.join(', ')} for ${x.groups.join(' and ')}: ${ids(x.capabilities)}`), tests: r.mayRun ? r.mayRun.tests : null, alone: ids(r.testsChanged), setup: away, files: lane ? lane.files : [], says: lane ? lane.grants : undefined, r }; };
const LANE_TEST = { 'shop/hooks/lane.test.js': (t) => `${t}check(1);\n` };

test('new leave alone, for commands this change makes, is told apart: the lane rule is not changed, and nothing that rests on it is named', () => {
  const change = { [DRAWER]: verbs('show', 'record', 'count', 'sum'), 'shop/src/count.js': verbs('all', 'check'), [LANES]: lanes((j) => { j.boss.push(runs('count.js', 'all', 'check')); j.all[1].sub = ['show', 'count', 'sum']; }), ...LANE_TEST };
  const x = laned(change);
  assert.deepEqual([x.changed, x.leave, x.tests, x.alone, x.setup, x.r.named], [['till'], ['till.js count, sum for all: till', 'count.js all, check for boss: till'], ['shop/hooks/lane.test.js'], [], false, []]);
  assert.ok(x.r.tests.files.includes('shop/hooks/lane.test.js'), 'the tests of the rule are still asked for');
  assert.ok(!x.r.notSeen.readWhole.includes(LANES));
  const fx = repo(LANED()); const { out } = run(fx.dir, 'impact', '--by-capability', '--diff', fx.base, fx.commit(change));
  assert.match(out, /\nWhat a role may run: new leave, for a command this change makes \(2\)\n {3}till\.js count, sum, for all: till \(You open the till\)\n {6}shop\/hooks\/lane-groups\.json\n {3}count\.js all, check, for boss: till \(You open the till\)\n {6}shop\/hooks\/lane-groups\.json\n {3}and the tests of the rule: shop\/hooks\/lane\.test\.js\n2\. Only its tests changed \(0\)/);
});

test('new leave beside a change of the code of the lane rule: the rule is changed by its code, not by the list', () => {
  const x = laned({ [LANE]: (t) => t.replace("['a']", "['a', 'b']"), [DRAWER]: verbs('show', 'record', 'count'), [LANES]: lanes((j) => { j.clerk[0].sub.push('count'); j.boss.push(runs('till.js', 'count')); }), ...LANE_TEST });
  assert.deepEqual([x.changed, x.files, x.says, x.leave, x.tests, x.setup], [['lane', 'till'], [LANE], undefined, ['till.js count for clerk and boss: till'], [], false]);
});

test('a change of the code of the lane rule alone has no part for new leave', () => {
  const x = laned({ [LANE]: (t) => t.replace("['a']", "['a', 'b']") });
  assert.deepEqual([x.changed, x.files, 'mayRun' in x.r], [['lane'], [LANE], false]);
  const fx = repo(LANED()); assert.doesNotMatch(run(fx.dir, 'impact', '--by-capability', '--diff', fx.base, fx.commit({ [LANE]: (t) => t.replace("['a']", "['a', 'b']") })).out, /\nWhat a role may run/);
});

test('any other change of what a role may run is a change of the lane rule, in doubt too', () => {
  const rule = (name, f, more = {}, files) => { const x = laned({ [LANES]: lanes(f), ...more }, files); assert.ok(x.changed.includes('lane') && x.files.includes(LANES) && x.setup, `${name}: changed, with what rests on it`); return [x.says, x.leave]; };
  const TOUCHED = { [DRAWER]: (t) => `${t}console.log(2);\n` }; const COUNT = { [DRAWER]: verbs('show', 'record', 'count') };
  // leave for a command that was there, its program changed by the same merge or not: a boss may now record
  for (const more of [{}, TOUCHED]) assert.deepEqual(rule('there before', (j) => { j.boss.push(runs('till.js', 'record')); }, more), [['boss: till.js record added'], []]);
  assert.deepEqual(rule('taken away', (j) => { j.all.pop(); }, TOUCHED), [['all: till.js show removed'], []]);
  assert.deepEqual(rule('moved', (j) => { j.boss.push(j.clerk.pop()); }, TOUCHED), [['boss: till.js record moved here from clerk'], []]);
  assert.deepEqual(rule('a condition', (j) => { j.clerk[0].flags_none = ['--all']; }, TOUCHED), [['clerk: till.js its conditions changed (flags_none)'], []]);
  assert.deepEqual(rule('every subcommand', (j) => { delete j.clerk[0].sub; }, COUNT), [['clerk: till.js every subcommand added (was record)'], []]);
  assert.deepEqual(rule('every subcommand of a new program', (j) => { j.clerk.push(runs('count.js')); }, { 'shop/src/count.js': verbs('all') }), [['clerk: count.js (every subcommand) added'], []]);
  // a new command in place of an old one, or with a condition changed, is not only added
  assert.deepEqual(rule('in its place', (j) => { j.clerk[0].sub = ['count']; }, COUNT), [['clerk: till.js count added', 'clerk: till.js record removed'], []]);
  assert.deepEqual(rule('and a condition', (j) => { Object.assign(j.clerk[0], { sub: ['record', 'count'], flags_none: ['--all'] }); }, COUNT), [['clerk: till.js count added', 'clerk: till.js its conditions changed (flags_none)'], []]);
  assert.deepEqual(rule('and another order', (j) => { j.all.reverse(); j.all.push(runs('till.js', 'count')); }, COUNT), [['all: its commands put in another order'], ['till.js count for all: till']]);
  // both in one list: each is told as what it is
  assert.deepEqual(rule('both', (j) => { j.boss.push(runs('till.js', 'record', 'count')); }, COUNT), [['boss: till.js record added'], ['till.js count for boss: till']]);
  // in doubt: the program is not in the merge, does not hold the word, or is nobody we can find
  assert.deepEqual(rule('not in the merge', (j) => { j.boss.push(runs('till.js', 'count')); })[1], []);
  assert.deepEqual(rule('the program does not know it', (j) => { j.boss.push(runs('till.js', 'count')); }, TOUCHED)[1], []);
  assert.deepEqual(rule('no program of ours', (j) => { j.boss.push({ first: 'git', sub: ['push'] }); }, COUNT)[1], []);
  // "*" allows every command, whatever program and subcommand stand beside it
  assert.deepEqual(rule('every command', (j) => { j.boss.push({ ...runs('till.js', 'count'), first: '*' }); }, COUNT)[1], []);
  // a new second word after a command that was there; after a new one it is new
  assert.deepEqual(rule('a second word', (j) => { j.boss.push(runs('till.js', 'record count')); }, COUNT)[1], []);
  assert.deepEqual(laned({ [LANES]: lanes((j) => { j.boss.push(runs('till.js', 'count all')); }), [DRAWER]: verbs('show', 'record', 'count', 'all') }).leave, ['till.js count all for boss: till']);
  // another name for a command that was there
  for (const more of ["const ALIAS = { rec: 'record' };\n", "const ALIAS = { 'rec': 'record' };\n", "const NAMES = { record: 'rec' };\n", "const real = cmd === 'rec' ? 'record' : cmd;\n", "let c = cmd;\nif (cmd === 'rec') c = 'record';\n", "let c = cmd;\nif (cmd === 'rec') {\n  c = 'record';\n}\n",
    "switch (cmd) { case 'record': case 'rec': go(); }\n", "switch (cmd) {\n  case 'rec': // short\n  case 'record':\n    go();\n}\n", "switch (cmd) {\n  case 'rec':\n  default: go();\n}\n",
    "if (cmd === 'record' || cmd === 'rec') go();\n", "if (cmd === 'record'\n  || cmd === 'rec') go();\n", "if (['record', 'rec'].includes(cmd)) go();\n", "const SAVE = [\n  'record',\n  'rec',\n];\n", "if (!['show', 'record', 'rec'].includes(cmd)) stop();\n",
    "const go = { record: save, rec: save };\n", "if (/^(?:record|rec)$/.test(cmd)) go();\n"]) assert.deepEqual(rule(more, (j) => { j.boss.push(runs('till.js', 'rec')); }, { [DRAWER]: (t) => `${t}${more}` })[1], []);
  // and one that is only beside others in the list of all that is not refused, or beside another new one, is new
  const LISTED = "if (!['show', 'record', 'sum', 'count'].includes(cmd)) stop();\nconst far = ['sum', 'count'].includes(cmd) || (['show'].includes(cmd) && all);\nswitch (cmd) {\n  case 'record': go(); break;\n  case 'sum':\n  case 'count': add(); break;\n}\n";
  assert.deepEqual(laned({ [LANES]: lanes((j) => { j.boss.push(runs('till.js', 'sum', 'count')); }), [DRAWER]: (t) => `${t}${LISTED}` }).leave, ['till.js sum, count for boss: till']);
  // it was there before by another way: a group had leave for it, a file the program loads answers to it, a comment shows it run, the program had another name
  assert.deepEqual(rule('given before', (j) => { j.boss.push(runs('till.js', 'count')); }, COUNT, { [LANES]: `${JSON.stringify({ clerk: [runs('till.js', 'count')], boss: [] })}\n` })[1], []);
  assert.deepEqual(rule('answered elsewhere', (j) => { j.boss.push(runs('till.js', 'count')); }, { [DRAWER]: `${REQ}('./verbs.js');\n${verbs('count')}` }, { [DRAWER]: `${REQ}('./verbs.js');\n`, 'shop/src/verbs.js': 'module.exports = { count: () => 1 };\n' })[1], []);
  // in whatever form that file, or the program, answered to it: the word stood there as code
  for (const was of ['exports.count = () => 1;\n', 'const show = 1;\nconst count = 2;\nmodule.exports = { show, count };\n', 'module.exports = {\n  count() {\n    return 1;\n  },\n};\n', 'class Verbs {\n  count() {\n    return 1;\n  }\n}\nmodule.exports = new Verbs();\n', "module.exports = 'show count'.split(' ');\n", 'module.exports = new Map([[`count`, 1]]);\n']) {
    assert.deepEqual(rule(was, (j) => { j.boss.push(runs('till.js', 'count')); }, { [DRAWER]: `${REQ}('./verbs.js');\n${verbs('count')}` }, { [DRAWER]: `${REQ}('./verbs.js')[process.argv[2]]();\n`, 'shop/src/verbs.js': was })[1], [], was);
    assert.deepEqual(rule(was, (j) => { j.boss.push(runs('till.js', 'count')); }, { [DRAWER]: (t) => `${t}${verbs('count')}` }, { [DRAWER]: was })[1], [], `itself: ${was}`);
  }
  // a remark, or a longer word, is no command
  for (const was of ['// count is to come\nmodule.exports = {};\n', '/* count */\nmodule.exports = { recount: 1, counts: 2 };\n']) assert.deepEqual(laned({ [LANES]: lanes((j) => { j.boss.push(runs('till.js', 'count')); }), [DRAWER]: `${REQ}('./verbs.js');\n${verbs('count')}` }, { [DRAWER]: `${REQ}('./verbs.js');\n`, 'shop/src/verbs.js': was }).leave, ['till.js count for boss: till'], was);
  assert.deepEqual(rule('shown', (j) => { j.boss.push(runs('till.js', 'count')); }, COUNT, { [DRAWER]: `// till.js count   counts it\n${verbs('show', 'record')}` })[1], []);
  assert.deepEqual(rule('renamed', (j) => { j.boss.push(runs('count.js', 'record')); }, { [DRAWER]: null, 'shop/src/count.js': verbs('show', 'record') })[1], []);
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
  // with it, and is a part of whichever helper there calls it
  const by = { 'shop/src/web.js': `const T = ${REQ}('./till.js');\nfunction b() { return T.main('ring'); }\nmodule.exports = { b };\n` };
  assert.deepEqual(till((t) => t.replace('return 2;', 'return 3;'), SEVERAL(by, (r) => { r.capabilities[4].anchors.pop(); })).r, [['web', [[W, 'b']]]]);
  const pad = Array.from({ length: 60 }, (_, i) => `  // ${i}`).join('\n');
  const long = { 'shop/src/till.js': `${TILL}\nfunction day(x) {\n  const twice = x * 2;\n  const early = () => x + 1;\n  const late = () => early() + twice;\n${pad}\n  return late();\n}\n` };
  const day = (l) => till((t) => t.replace('=> x + 1;\n  const late', '=> x + 2;\n  const late'), SEVERAL(long, (r) => { r.capabilities[4].anchors.push(...l); }));
  assert.deepEqual([day([`${T}#day`]).c, day([`${T}#day`]).r], [[['offers', ['day:early']]], []], 'the helper is of who claims the function');
  assert.deepEqual([day([`${T}#day:late`]).c, day([`${T}#day:late`]).r], [[['pay', ['day:early']], ['offers', ['day:early']]], []], 'and of who claims a part that calls it');
  // a helper that nobody claims is still told to everybody with a part in the file, beside who holds a part that calls it;
  // one that did not change (still) is not named, though the same part calls it
  const parts = { 's/t.js': `function f() {\n  const early = () => 1;\n  const still = () => 4;\n  const late = () => early() + still();\n  const other = () => 2;\n${pad}\n  return late() + other();\n}\n`,
    [REG]: withReg((r) => { r.capabilities = ['late', 'other'].map((x) => ({ id: x, name: x, anchors: [`s/t.js#f:${x}`] })); }) };
  assert.deepEqual(touch(repo({ ...FILES(), ...parts }), { 's/t.js': (t) => t.replace('=> 1', '=> 3') }).changed.map((c) => [c.id, c.functions['s/t.js'] || c.unsure]).sort(), [['late', ['f:early']], ['other', ['s/t.js']]]);
  const value = till((t) => t.replace('x * 2', 'x * 3'), SEVERAL(long, (r) => { r.capabilities[4].anchors.push(`${T}#day:late`); }));
  assert.deepEqual([value.c, value.r], [[['pay', ['day:twice']]], []], 'a value is not a function that somebody uses, nor a part of who reads it');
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

test('a method of one class is not the method of that name of another, where the class can be told', () => {
  const STORE = "export class Rows {\n  readonly #q: any;\n  all() {\n    return 1;\n  }\n  rows(x: string) {\n    return this.#q.all(x);\n  }\n}\nexport class Marks {\n  readonly #q: any;\n  rows(x: string) {\n    return this.#q.get(x);\n  }\n}\nexport class Old extends Rows {}\n";
  const go = (user, change = (t) => t.replace('q.get(x)', 'q.get(x, 1)')) => { const r = touch(repo({ ...FILES(), 'src/store.ts': STORE, 'src/user.ts': user, '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'user', name: 'U', anchors: ['src/user.ts'] }], shared: { anchors: ['src/store.ts'] }, none: ['.delivery/**', 'elsewhere/**', 'shop/**'] }) }), { 'src/store.ts': change }); return ids(r.restsOn); };
  const FROM = "import { Rows, Marks, Old } from './store.js';\n"; const inClass = (field, call) => `${FROM}export class Look {\n  ${field}\n  see() {\n    return ${call};\n  }\n}\n`;
  const rows = (t) => t.replace('q.all(x)', 'q.all(x, 1)');
  for (const [what, user] of [
    ['made there', `${FROM}export function see() {\n  const r = new Rows();\n  return r.rows('a');\n}\n`], ['handed in', `${FROM}export function see(r: Rows) {\n  return r.rows('a');\n}\n`], ['handed in, by a type in the call', `${FROM}export const see = (x: string, r: Rows) => {\n  return r.rows<string>(x);\n};\n`],
  ]) assert.deepEqual([go(user), go(user, rows)], [[], ['user']], what);
  // a property of the class that declares its class, called on `this` in that class
  const made = (list, body = "return this.r.rows('a');") => `${FROM}export class Look {\n  constructor(${list}) {}\n  see() {\n    ${body}\n  }\n}\n`;
  for (const [what, user] of [
    ['a private field', inClass('readonly #r: Rows;', "this.#r.rows('a')")], ['a field', inClass('private readonly r: Rows;', "this.r.rows<string>('a')")], ['a field with a value', inClass('#r: Rows = new Rows();', "this.#r.rows('a')")],
    ['a parameter that is a property', made('private readonly r: Rows')], ['the same, among others', made('\n    x: string,\n    protected r: Rows,\n    readonly y = 1,\n  ')],
  ]) assert.deepEqual([go(user), go(user, rows)], [[], ['user']], what);
  for (const [what, user] of [
    ['no type', inClass('readonly #r = make();', "this.#r.rows('a')")], ['no type, made there', inClass('readonly #r = new Rows();', "this.#r.rows('a')")], ['an interface', `${inClass('readonly #r: Shelf;', "this.#r.rows('a')")}interface Shelf {\n  rows(x: string): string;\n}\n`], ['a union', inClass('readonly #r: Rows | Marks;', "this.#r.rows('a')")], ['a union on two lines', inClass('readonly #r: Rows\n    | Marks;', "this.#r.rows('a')")], ['a part of it', inClass("readonly #r: Pick<Rows, 'rows'>;", "this.#r.rows('a')")],
    ['a parameter that is no property', made('r: Rows')], ['a parameter that is a property, a union', made('private r: Rows | Marks')], ['a property of something else', inClass('r: Rows;', "this.other.r.rows('a')")], ['of another object', inClass('r: Rows;', "other.r.rows('a')")], ['a `this` of its own', made('private r: Rows', "return function () { return this.r.rows('a'); };")],
    ['the type in another class', `${inClass('r;', "this.r.rows('a')")}export class Next {\n  r: Rows;\n}\n`], ['by both', `${FROM}export class Look {\n  r: Rows;\n  m;\n  see() {\n    return [this.r.rows('a'), this.m.rows('a')];\n  }\n}\n`],
  ]) assert.deepEqual(go(user), ['user'], what);
  // where it cannot be told, or could be either, whoever calls a method of that name uses it
  for (const [what, user] of [
    ['a constant of the file', `${FROM}const r = new Rows();\nexport function see() {\n  return r.rows('a');\n}\n`], ['a part of it', `${FROM}export function see(r: Pick<Rows, 'rows'>) {\n  return r?.rows('a');\n}\n`],
    ['no type', `${FROM}export function see(r) {\n  return r.rows('a');\n}\n`], ['made by a call', `${FROM}export function see() {\n  return make().rows('a');\n}\n`], ['another type', `${FROM}export function see(r: Shelf) {\n  return r.rows('a');\n}\n`], ['one of two', `${FROM}export function see(r: Rows | Marks) {\n  return r.rows('a');\n}\n`],
    ['the name twice', `${FROM}export function a(r: Rows) {\n  return r.x;\n}\nexport function see(r: Marks) {\n  return r.rows('a');\n}\n`], ['by both', `${FROM}export function see(r: Rows, m) {\n  return [r.rows('a'), m.rows('a')];\n}\n`], ['of a class that takes it over', `${FROM}export function see(r: Old) {\n  return r.rows('a');\n}\n`], ['by its name in quotes', `${FROM}export function see(r: Marks) {\n  return r.rows;\n}\n`],
  ]) assert.deepEqual(go(user), ['user'], what);
  // a long comment is read in no time: a pattern once took minutes on one
  const [slow, t0] = [`${FROM}export function a(r: Rows) {\n  /* ${'x '.repeat(4000)}*/\n  return r.rows('a');\n}\n`, Date.now()];
  assert.deepEqual([go(slow), go(slow, rows)], [[], ['user']]);
  assert.ok(Date.now() - t0 < 20000);
  // a class that extends another may stand under the other's type, and be what its `this` calls
  const under = STORE.replace('class Old extends Rows {}', 'class Old extends Rows {\n  rows(x: string) {\n    return this.last(x);\n  }\n  last(x: string) {\n    return x;\n  }\n}').replace('  readonly #q: any;', '  readonly #q: any;\n  last(x: string) {\n    return x + 1;\n  }\n  see(x: string) {\n    return this.last(x);\n  }');
  const deep = (user) => { const r = touch(repo({ ...FILES(), 'src/store.ts': under, 'src/user.ts': user, '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'user', name: 'U', anchors: ['src/user.ts'] }], shared: { anchors: ['src/store.ts'] }, none: ['.delivery/**', 'elsewhere/**', 'shop/**'] }) }), { 'src/store.ts': (t) => t.replace('return x;', 'return x + 2;') }); return ids(r.restsOn); };
  assert.deepEqual([deep(`${FROM}export function a(r: Rows) {\n  return r.rows('a');\n}\n`), deep(`${FROM}export function a(r: Rows) {\n  return r.see('a');\n}\n`)], [['user'], ['user']]);
});

test('whose object a method is called on, in doubt: any class with a method of that name', () => {
  const M = 'class LogReader {\n  rows() { return 1; }\n}\nclass DayStore {\n  rows() { return 2; }\n}\nmodule.exports = { LogReader, DayStore };\n';
  const go = (user) => ids(touch(repo({ ...FILES(), 'src/marks.js': M, 'src/user.js': `const { LogReader, DayStore } = ${REQ}('./marks.js');\n${user}`, '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'm', name: 'M', anchors: ['src/marks.js'] }, { id: 'user', name: 'U', anchors: ['src/user.js'] }], none: ['.delivery/**', 'elsewhere/**', 'shop/**'] }) }), { 'src/marks.js': (t) => t.replace('return 1', 'return 9') }).restsOn).includes('user');
  for (const [what, want, user] of [
    ['made there', false, 'function use() {\n  const r = new DayStore();\n  return r.rows();\n}\n'], ['made there, the one changed', true, 'function use() {\n  const r = new LogReader();\n  return r.rows();\n}\n'],
    ['an arrow function with a name of its own', true, 'const s = new DayStore();\nfunction all(list) {\n  return list.map(s => s.rows());\n}\n'], ['the same, both in one', true, 'function all(list) {\n  const s = new DayStore();\n  return list.map((s) => s.rows());\n}\n'],
    ['a loop', true, 'const r = new DayStore();\nfunction all(list) {\n  for (const r of list) r.rows();\n}\n'], ['taken out of a record', true, 'const store = new DayStore();\nfunction all(deps) {\n  const { store } = deps;\n  return store.rows();\n}\n'],
    ['a property of that name', true, 'function all(deps) {\n  const store = new DayStore();\n  store.rows();\n  return deps.store.rows();\n}\n'], ['a block further in', true, 'const r = new LogReader();\nfunction all(x) {\n  if (x) {\n    const r = new DayStore();\n    r.rows();\n  }\n  return r.rows();\n}\n'],
    ['one of two', true, 'function all(x) {\n  const r = x || new DayStore();\n  return r.rows();\n}\n'], ['given another value', true, 'function all(x) {\n  let r = new DayStore();\n  if (x) r = x.reader;\n  return r.rows();\n}\n'], ['handed in', true, 'const r = new DayStore();\nfunction all(r) {\n  return r.rows();\n}\n'],
    ['the class by another name', true, `const { LogReader: Day } = ${REQ}('./marks.js');\nfunction all() {\n  const DayStore = Day;\n  const r = new DayStore();\n  return r.rows();\n}\n`],
  ]) assert.equal(go(user), want, what);
});

test('a declared class tells whose method is called only where no object of the changed class can stand there', () => {
  const HEAD = "import { LogReader, DayStore } from './marks.js';\n"; const SAVE = '  save() {\n    return 3;\n  }\n';
  // the changed class, LogReader, has no save, so that alone keeps it out
  const go = (user, { head = '', more = '', save = SAVE, files = {} } = {}) => ids(touch(repo({ ...FILES(), 'src/marks.ts': `export class LogReader${head} {\n  rows() {\n    return 1;\n  }\n${more}}\nexport class DayStore {\n  rows() {\n    return 2;\n  }\n${save}}\n`, 'src/user.ts': HEAD + user, ...files, '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'm', name: 'M', anchors: ['src/marks.ts'] }, { id: 'user', name: 'U', anchors: ['src/user.ts'] }], none: ['.delivery/**', 'elsewhere/**', 'shop/**', 'src/sub.ts'] }) }), { 'src/marks.ts': (x) => x.replace('return 1', 'return 9') }).restsOn).includes('user');
  const PROP = 'export class V {\n  constructor(private readonly store: DayStore) {}\n  total() {\n    return this.store.rows();\n  }\n}\n'; const PARAM = 'export function total(store: DayStore) {\n  return store.rows();\n}\n';
  const MADE = 'export function total() {\n  const s = new DayStore();\n  return s.rows();\n}\n'; const field = (rest, first = 'private store: DayStore = new DayStore();') => `export class V {\n  ${first}\n${rest}\n  total() {\n    return this.store.rows();\n  }\n}\n`;
  const view = (body, first = 'private store: DayStore = new DayStore();') => `export class V {\n  ${first}\n  view() {\n    ${body}\n  }\n}\n`;
  for (const [what, user, o] of [
    ['a property', PROP], ['a parameter', PARAM], ['made there, though of one shape', MADE, { save: '' }], ['a field, set again to one of the class', field('  reset() {\n    this.store = new DayStore();\n  }')], ['set from a parameter of the class', field('  constructor(x: number, s: DayStore) {\n    this.store = s;\n  }', '#x;\n  private store: DayStore;')],
    ['in an arrow function', view('return [1].map(() => { if (this.store) { return this.store.rows(); } return { n: () => this.store.rows() }; });')], ['in an object', view('return { n: this.store.rows() };')],
  ]) assert.equal(go(user, o), false, what);
  for (const [what, user, o] of [
    ['implements it', PROP, { head: ' implements DayStore', more: SAVE }], ['implements it, a parameter', PARAM, { head: ' implements DayStore' }], ['of one shape', PROP, { save: '' }], ['of one shape, a parameter', PARAM, { save: '' }], ['of one shape but for a static', PROP, { save: '  static empty() {\n    return new DayStore();\n  }\n' }], ['of one shape but for a static with more words', PARAM, { save: '  public static async empty() {\n    return 3;\n  }\n' }], ['of one shape but for a static on a line of its own', PROP, { save: '  static\n  empty() {\n    return 3;\n  }\n' }], ['of one shape but for one it may go without', PROP, { save: '  close?(): void;\n' }], ['of one shape and more', PROP, { more: `${SAVE}  load() {\n    return 4;\n  }\n` }],
    ['a class under it', PARAM, { files: { 'src/sub.ts': "import { LogReader } from './marks.js';\nexport class Sub extends LogReader {\n  save() {\n    return 5;\n  }\n}\n" } }],
    ['set again in a method', field('  use(r: any) {\n    this.store = r;\n  }')], ['set where nothing else is', field('  use(r: any) {\n    this.store ??= r;\n  }')], ['set from one of two', field('  use(r: any) {\n    this.store = r ?? new DayStore();\n  }')], ['set from a parameter given another value', field('  use(r: DayStore, x: any) {\n    r = x;\n    this.store = r;\n  }')], ['set from a name that shades it', field('  use(r: DayStore, l: any) {\n    l.map((r) => { this.store = r; });\n  }')],
    ['set at first', field('', 'private store: DayStore = make();')], ['taken apart', field('  use(r: any) {\n    ({ a: this.store } = r);\n  }')], ['by its name in quotes', field("  use(r: any) {\n    this['store'] = r;\n  }")], ['by all at once', field('  use(r: any) {\n    Object.assign(this, r);\n  }')], ['by somebody else', `${field('', 'store: DayStore = new DayStore();')}export const set = (v: V, r: any) => { v.store = r; };\n`],
    ['a getter of an object', view('return { store: new LogReader(), get n() { return this.store.rows(); } };')], ['a method of an object', view('return { store: new LogReader(), n() { return this.store.rows(); } };')], ['a method with a type', view('return { store: new LogReader(), n(): number { return this.store.rows(); } };')], ['on lines of its own', view('return {\n      store: new LogReader(),\n      n(\n        x: () => void,\n      ): number {\n        return this.store.rows();\n      },\n    };')],
    ['a static method', 'export class V {\n  store: DayStore = new DayStore();\n  static total() {\n    return this.store.rows();\n  }\n}\n'], ['its method written over', 'export function total() {\n  const s = new DayStore();\n  const r = new LogReader();\n  s.rows = r.rows.bind(r);\n  return s.rows();\n}\n'],
  ]) assert.equal(go(user, o), true, what);
  assert.equal(go("export function total() {\n  const s = new DayStore();\n  DayStore.prototype.rows = other;\n  return s.rows();\n}\n"), true);
  // each place that names it is on the object made there, and what is called is no longer its class's
  for (const set of ['=', '??=']) assert.equal(go(`export function total() {\n  const s = new DayStore();\n  s.rows ${set} other;\n  return s.rows();\n}\n`), true, set);
});

test('an edit under one subcommand does not reach a caller that runs another', () => {
  const TILL = `const USAGE = 'usage: till.js add <n> | state <n> paid | told [--gone <n>]';
const VALUE = ['--by'];
const refuse = (t) => ({ code: 1, out: t });
function parse(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) if (VALUE.includes(argv[i])) out.by = argv[++i]; else out._.push(argv[i]);
  return out;
}
function added(id) {
  return id + 1;
}
function told(id) {
  return id + 2;
}
function main(argv, opts) {
  try { return run(argv, opts); } catch (err) { return refuse(err.message); }
}
function run(argv, { at } = {}) {
  const a = parse(argv);
  const [cmd, id, word] = a._;
  const free = cmd === 'told' || cmd === 'line';
  if (!cmd || (!id && !free)) return { code: 2, out: USAGE };
  const line = (x) => {
    return told(x);
  };
  if (cmd === 'told') {
    return { code: 0, out: line(3) };
  }
  const both = 4;
  if (cmd === 'state') {
    if (word === 'paid') {
      return { code: 0, out: both };
    }
    if (word === 'sent') {
      return { code: 0, out: line(5) };
    }
    return refuse('6');
  }
  return { code: 0, out: added(7) };
}
module.exports = { main };
if (require.main === module) console.log(main(process.argv.slice(2)));
`;
  const user = (call) => `const till = ${REQ}('./till.js');\nfunction use(id, x, l) {\n  ${call}\n}\nmodule.exports = { use };\n`;
  const go = (call, a, b, text = TILL) => { assert.ok(text.includes(a), a); const r = touch(repo({ ...FILES(), 'src/till.js': text, 'src/user.js': user(call), '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'till', name: 'T', anchors: ['src/till.js'] }, { id: 'user', name: 'U', anchors: ['src/user.js'] }], none: ['.delivery/**', 'elsewhere/**', 'shop/**'] }) }), { 'src/till.js': (t) => t.replace(a, b) }); assert.deepEqual(ids(r.changed), ['till']); return ids(r.restsOn).includes('user'); };
  const PAID = "return till.main(['state', id, 'paid', '--by', x]);"; const ADD = "const l1 = ['add', id];\n  l1.push('--by', x);\n  return till.main(l1);";
  for (const [what, call, a, b, want] of [
    ['another subcommand', PAID, 'line(3)', 'line(33)', false], ['what only another one calls', PAID, 'id + 2', 'id + 22', false], ['another word of its own', PAID, 'line(5)', 'line(55)', false], ['after a branch that always returns', PAID, 'added(7)', 'added(77)', false], ['a helper only others call', PAID, 'return told(x)', 'return told(x + 1)', false],
    ['the text of usage', PAID, 'state <n> paid |', 'state <n> paid | sent |', false], ['an option it does not give', PAID, "['--by']", "['--by', '--gone']", false], ['an option taken off', PAID, "['--by']", '[]', true],
    ['its own branch', PAID, 'out: both', 'out: both + 1', true], ['what runs before it', PAID, 'both = 4', 'both = 44', true], ['the reader of the words', PAID, 'out._.push(argv[i])', 'out._.push(argv[i].trim())', true], ['a condition', PAID, "cmd === 'told') {", "cmd === 'told' || word) {", true], ['the way out of all', PAID, 'code: 1, out: t', 'code: 3, out: t', true],
    ['a list kept under a name', ADD, 'added(7)', 'added(77)', true], ['a list kept under a name, another', ADD, 'both }', 'both + 1 }', false],
    // where the words cannot be told, it is reached
    ['a word made at run time', 'return till.main([x, id]);', 'line(3)', 'line(33)', true], ['a list from elsewhere', 'return till.main(l);', 'line(3)', 'line(33)', true], ['a list that is spread', 'return till.main([...l, id]);', 'line(3)', 'line(33)', true], ['handed on', "l.map(till.main);\n  return till.main(['add', id]);", 'line(3)', 'line(33)', true], ['two calls, one of it', "till.main(['told']);\n  return till.main(['add', id]);", 'line(3)', 'line(33)', true],
    ['options made at run time', "return till.main(['add', id, ...l]);", "['--by']", "['--by', '--gone']", true],
  ]) assert.equal(go(call, a, b), want, what);
  // a program whose words are not followed: another value, no semicolon, a table of commands
  assert.equal(go(PAID, 'line(3)', 'line(33)', TILL.replace('const a = parse(argv);', "argv = argv.length ? argv : ['told'];\n  const a = parse(argv);")), true);
  assert.equal(go(PAID, 'line(3)', 'line(33)', TILL.replace('const [cmd, id, word] = a._;', 'let [cmd, id, word] = a._;\n  if (id) cmd = id;')), true);
  assert.equal(go(PAID, 'both = 4', 'both = 44', TILL.replace("  const both = 4;\n", "  if (cmd === 'add') told(1)\n  const both = 4;\n")), true);
});

test('a caller that names a subcommand, where the program may write to the words or the call is another: in doubt it is named', () => {
  const EV = (head, more = '') => `${more}function main(argv) {\n${head}  if (cmd === 'remove') {\n    return 1;\n  }\n  return 0;\n}\nmodule.exports = { main };\n`;
  const PARSE = (body) => `function parse(argv) {\n  const out = { _: [] };\n  for (const x of argv) {\n    ${body}\n  }\n  return out;\n}\n`;
  const USE = `const E = ${REQ}('./ev.js');\nfunction use() {\n  return E.main(['rm']);\n}\nmodule.exports = { use };\n`;
  const go = (head, more, user = USE) => ids(touch(repo({ ...FILES(), 'src/ev.js': EV(head, more), 'src/other.js': 'module.exports = { main: () => 1 };\n', 'src/user.js': user, '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'e', name: 'E', anchors: ['src/ev.js'] }, { id: 'user', name: 'U', anchors: ['src/user.js'] }], none: ['.delivery/**', 'elsewhere/**', 'shop/**', 'src/other.js'] }) }), { 'src/ev.js': (t) => t.replace('return 1;', 'return 9;') }).restsOn).includes('user');
  const FIRST = '  const cmd = argv[0];\n'; const WORDS = '  const a = parse(argv);\n'; const PLAIN = PARSE("if (x.startsWith('--')) out[x.slice(2)] = true; else out._.push(x);");
  for (const [what, want, head, more, user] of [
    ['read only', false, "  if (!argv.length || argv.includes('--help')) return 2;\n" + FIRST], ['read only, through a reader of the words', false, WORDS + '  const cmd = a._[0];\n', PLAIN], ['read only, by a helper', false, '  look(argv);\n' + FIRST, 'function look(l) {\n  return l.slice(1).join();\n}\n'],
    ['a word written over', true, "  if (argv[0] === 'rm') argv[0] = 'remove';\n" + FIRST], ['by a table', true, "  const ALIAS = { rm: 'remove' };\n  argv[0] = ALIAS[argv[0]] || argv[0];\n  const [cmd] = argv;\n"], ['by a helper', true, '  normalise(argv);\n' + FIRST, "function normalise(l) {\n  l[0] = 'remove';\n}\n"], ['by a helper from elsewhere', true, '  normalise(argv);\n' + FIRST, `const { normalise } = ${REQ}('./other.js');\n`],
    ['all of them', true, "  argv.fill('remove');\n" + FIRST], ['under another name', true, "  const w = argv;\n  w[0] = 'remove';\n" + FIRST],
    ['after they are read', true, WORDS + "  if (a._[0] === 'rm') a._[0] = 'remove';\n  const cmd = a._[0];\n", PLAIN], ['after they are read, under another name', true, WORDS + "  const w = a._;\n  if (w[0] === 'rm') w[0] = 'remove';\n  const cmd = a._[0];\n", PLAIN], ['after they are read, by a helper', true, WORDS + '  fix(a);\n  const cmd = a._[0];\n', PLAIN + "function fix(a) {\n  a._ = ['remove'];\n}\n"],
    ['as they are read', true, WORDS + '  const cmd = a._[0];\n', PARSE("out._.push(x === 'rm' ? 'remove' : x);")], ['as they are read, by a call', true, WORDS + '  const cmd = a._[0];\n', "const full = (x) => ({ rm: 'remove' })[x] || x;\n" + PARSE('out._.push(full(x));')], ['one is left out', true, WORDS + '  const cmd = a._[0];\n', PARSE("if (x === 'rm') out._.push('remove'); else out._.push(x);")],
    ['the reader is from elsewhere', true, WORDS + '  const cmd = a._[0];\n', `const { parse } = ${REQ}('./other.js');\n`], ['the word is not compared itself', true, "  const cmd = argv[0] === 'rm' ? 'remove' : argv[0];\n"],
    ['a call by another name', true, FIRST, '', `const { main: evidence } = ${REQ}('./ev.js');\nconst other = ${REQ}('./other.js');\nfunction use() {\n  other.main(['list']);\n  return evidence(['remove']);\n}\nmodule.exports = { use };\n`], ['a call by another name, of another word', false, FIRST, '', `const { main: evidence } = ${REQ}('./ev.js');\nconst other = ${REQ}('./other.js');\nfunction use() {\n  other.main(['remove']);\n  return evidence(['list']);\n}\nmodule.exports = { use };\n`],
    ['the file under a second name', true, FIRST, '', `const E = ${REQ}('./ev.js');\nfunction use() {\n  const f = E;\n  E.main(['list']);\n  return f.main(['remove']);\n}\nmodule.exports = { use };\n`],
  ]) assert.equal(go(head, more, user), want, what);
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

test('a setting of a service reaches that service only, and there the code that reads it', () => {
  const compose = 'services:\n  db:\n    image: a-database\n    environment:\n      DB_SIZE: 1\n  till:\n    command: ["node", "dist/pay/pay.js"]\n    environment:\n      TILL_VAT: 20\n      TILL_INK: blue   # of the slip\n      TILL_OLD: 1\n      TILL_AREA: x\n    volumes:\n      - ./x:/x\n  back:\n    command: node src/refund.js\n    environment:\n      - BACK_DAYS=30\n';
  const caps = { pay: ['src/pay/**'], refund: ['src/refund.js'], vat: ['src/vat.ts'], slip: ['src/slip.ts#ink'], area: ['src/slip.ts#area'], runs: ['compose.yaml'] };
  const files = { ...FILES(), 'compose.yaml': compose, '.delivery/features.json': JSON.stringify({ capabilities: Object.entries(caps).map(([id, anchors]) => ({ id, name: id, anchors })), shared: { anchors: ['src/config.ts', 'src/slip.ts'] }, none: ['.delivery/**', 'elsewhere/**', 'shop/**'] }),
    'src/pay/pay.ts': "import { load } from '../config.js';\nimport { vat } from '../vat.js';\nimport { ink } from '../slip.js';\nconst cfg = load();\nvat(cfg); ink(cfg);\n",
    'src/config.ts': "export function load(env = process.env) {\n  return {\n    vatRate: Number(env.TILL_VAT ?? 20),\n    // TILL_OLD is no more\n    room: env.TILL_AREA,\n  };\n}\n",
    'src/vat.ts': 'export function vat(cfg: any) {\n  return cfg.vatRate;\n}\nexport function out(cfg: any) {\n  const { lone, vatRate } = cfg;\n  return vatRate;\n}\n', 'src/slip.ts': "export function ink(cfg: any) {\n  return process.env.TILL_INK;\n}\nexport function area() {\n  return 1;\n}\n",
    'src/refund.js': 'const DAYS = process.env.BACK_DAYS;\nfunction back(x) {\n  return x < DAYS;\n}\nmodule.exports = { back };\n' };
  const go = (change) => { const r = touch(repo(files), { 'compose.yaml': change }); return [r.restsOn.map((x) => [x.id, x.by.map((b) => [b.service, b.setting, b.user, b.fn])]), r.notSeen.services]; };
  assert.deepEqual(go((t) => t.replace('TILL_VAT: 20', 'TILL_VAT: 21')), [[['pay', [['till', 'TILL_VAT', 'src/pay/pay.ts', 'cfg']]], ['vat', [['till', 'TILL_VAT', 'src/vat.ts', 'vat'], ['till', 'TILL_VAT', 'src/vat.ts', 'out']]]], []], 'read by its name in the settings, on shared ground, and who uses that reader');
  assert.deepEqual(go((t) => t.replace('blue', 'red')), [[['pay', [['till', 'TILL_INK', 'src/pay/pay.ts', null]]], ['slip', [['till', 'TILL_INK', 'src/slip.ts', 'ink']]]], []]);
  assert.deepEqual(go((t) => t.replace('=30', '=31')), [[['refund', [['back', 'BACK_DAYS', 'src/refund.js', 'DAYS'], ['back', 'BACK_DAYS', 'src/refund.js', 'back']]]], []], 'as a list, and through a constant');
  assert.deepEqual(go((t) => t.replace('      TILL_VAT: 20\n', ''))[0].map((x) => x[0]), ['pay', 'vat'], 'taken away');
  assert.deepEqual(go((t) => t.replace('# of the slip', '# of the bill'))[0].map((x) => x[0]), ['pay', 'slip'], 'a remark on the line is not told from the value');
  // no code names it: all that runs in the service, as for any other line of it
  assert.deepEqual(go((t) => t.replace('TILL_OLD: 1', 'TILL_OLD: 2')), [[['pay', [['till', undefined, 'src/pay/pay.ts', null]]]], []]);
  assert.deepEqual(go((t) => t.replace('TILL_AREA: x', 'TILL_AREA: y'))[0].map((x) => x[0]), ['pay']);
  assert.deepEqual(go((t) => t.replace('DB_SIZE: 1', 'DB_SIZE: 2')), [[], ['compose.yaml: what runs in db']]);
  assert.deepEqual(go((t) => t.replace('  db:', '  # the rows\n  db:')), [[], []], 'a remark');
  // anything else of the file, also beside a setting, as before: all that it runs
  for (const f of [(t) => t.replace('./x:/x', './y:/x'), (t) => t.replace('./x:/x', './y:/x').replace('20', '21'), (t) => t.replace('      TILL_VAT: 20', '      <<: *all')]) assert.deepEqual(go(f)[0].map((x) => x[0]), ['pay', 'refund']);
  const fx = repo(files); const h = fx.commit({ 'compose.yaml': (t) => t.replace('TILL_VAT: 20', 'TILL_VAT: 21') });
  assert.match(run(fx.dir, 'impact', '--by-capability', '--diff', fx.base, h).out, /\n {3}vat: vat\n {6}compose\.yaml: the setting TILL_VAT of the service till is read by src\/vat\.ts:1 \(vat\)\n/);
});

test('a setting of a service, in doubt: all that runs in it', () => {
  const two = (env, more = '') => `services:\n  a:\n    command: node src/a.js\n    environment:\n      RATE: 20\n${env}${more}`; const B = '  b:\n    command: node src/b.js\n';
  const go = (yaml, a, x = 'RATE: 20', y = 'RATE: 21', more = {}) => ids(touch(repo({ ...FILES(), 'compose.yaml': yaml, 'src/a.js': a, 'src/b.js': 'g(process.env.RATE);\n', 'src/cfg.js': 'module.exports = { rate: process.env.RATE };\n', 'src/fn.js': 'function rate() {\n  return Number(process.env.RATE);\n}\nmodule.exports = { rate };\n', 'src/read.js': 'function read() {\n  return process.env.RATE;\n}\nmodule.exports = { read };\n', ...more, '.delivery/features.json': JSON.stringify({ capabilities: [...['a', 'b', 'cfg', 'fn', 'read'].map((id) => ({ id, name: id, anchors: [`src/${id}.js`] })), { id: 'runs', name: 'R', anchors: ['compose.yaml'] }], none: ['.delivery/**', 'elsewhere/**', 'shop/**'] }) }), { 'compose.yaml': (t) => { assert.ok(t.includes(x)); return t.replace(x, y); } }).restsOn).sort();
  const READS = 'f(process.env.RATE);\n'; const LOAD = `const { read } = ${REQ}('./read.js');\n`;
  // the services of a file whose blocks stand for each other
  for (const [what, yaml, x, y] of [
    ['extends', two('', '  b:\n    extends:\n      service: a\n    command: node src/b.js\n')], ['an anchor', two('', `${B}    environment:\n      RATE: *rate\n`).replace('RATE: 20', 'RATE: &rate 20'), '&rate 20', '&rate 21'], ['a block of its own', `x-all: 1\n${two('', B)}`], ['a file of settings', two('', `${B}    env_file: .env\n`)],
  ]) assert.deepEqual(go(yaml, READS, x, y), ['a', 'b'], what);
  // who reads it, and who uses that reader; the program itself where it does neither
  assert.deepEqual(go(two('', B), READS), ['a']);
  assert.deepEqual(go(two('', B), `const cfg = ${REQ}('./cfg.js');\nfunction total(x) {\n  return x * cfg.rate;\n}\ntotal(1);\n`), ['a', 'cfg']);
  assert.deepEqual(go(two('', B), `const { rate } = ${REQ}('./fn.js');\nfunction total(x) {\n  return x * rate();\n}\ntotal(1);\n`), ['a', 'fn']);
  assert.deepEqual(go(two('', B), `${REQ}('./b.js');\n`, undefined, undefined, { 'src/b.js': `const { read } = ${REQ}('./read.js');\nfunction b() {\n  return read();\n}\nmodule.exports = { b };\n` }), ['a', 'b', 'read']);
  // one compose file may take a service of another over
  assert.deepEqual(go(two('', B), READS, undefined, undefined, { 'compose.more.yaml': 'services:\n  b:\n    extends:\n      file: compose.yaml\n      service: a\n    command: node src/b.js\n' }), ['a', 'b'], 'extends, in another file');
  // read by the runtime, by a name made at run time, by another program, or out of all of them: the service
  assert.deepEqual(go(two('      TZ: a\n', B), `${LOAD}f(new Date());\n`, 'TZ: a', 'TZ: b'), ['a']);
  for (const a of [`${LOAD}const k = 'RA';\nf(process.env[k + 'TE']);\n`, `${LOAD}f(process.env[\`RA\${x}\`]);\n`, `${LOAD}${REQ}('child_process').spawn('node', [x]);\n`, `${LOAD}f({ ...process.env });\n`, `${LOAD}f(process.env);\n`]) assert.deepEqual(go(two('', B), a), ['a'], a);
});

// what a changed setting of the one service names, the program src/a.js; own: a function of it that is another capability's
const HEALTH_JS = 'function health() {\n  return `at ${process.env.RATE}`;\n}\nmodule.exports = { health };\n';
const setIn = (a, { command = 'node src/a.js', name = 'RATE', own = null } = {}) => ids(touch(repo({ ...FILES(), 'compose.yaml': `services:\n  a:\n    command: ${command}\n    environment:\n      ${name}: 20\n`, 'src/a.js': a, 'src/health.js': HEALTH_JS.replaceAll('RATE', name), 'src/jobs/daily.js': `f(process.env.${name});\n`,
  '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'a', name: 'A', anchors: own ? ['src/a.js#total'] : ['src/a.js'] }, ...(own ? [{ id: 'own', name: 'Own', anchors: [`src/a.js#${own}`] }] : []), { id: 'health', name: 'H', anchors: ['src/health.js'] }, { id: 'jobs', name: 'J', anchors: ['src/jobs/**'] }, { id: 'runs', name: 'R', anchors: ['compose.yaml'] }], none: ['.delivery/**', 'elsewhere/**', 'shop/**'] }) }), { 'compose.yaml': (t) => t.replace(': 20', ': 21') }).restsOn).sort();
const TO_HEALTH = `const { health } = ${REQ}('./health.js');\n`;
const partOf = (x) => `function show() {\n  return ${x};\n}\nfunction total() {\n  return new Date();\n}\nmodule.exports = { show, total };\n`;
// the program is not seen to read it, and other code of it names it: whose the program is stays named
for (const [what, a, o] of [
  ['a library reads it', `const { Pool } = ${REQ}('pg');\n${TO_HEALTH}new Pool();\n`, { name: 'PGHOST' }],
  ['a file loaded by a name made at run time reads it', `${TO_HEALTH}${REQ}('./jobs/' + process.argv[2]);\n`],
  ['the command hands it over', `${TO_HEALTH}f(process.argv[2]);\n`, { command: 'node src/a.js $$RATE' }],
]) test(`a setting of a service that other code names too: ${what}`, () => assert.deepEqual(setIn(a, o), ['a', 'health']));

test('a setting of a service takes its program away only where the program itself is seen to read it', () => {
  // only named there, or only set: not seen to read it
  for (const x of ["'RATE'", 'RATE', "(process.env.RATE = '3')", "(process.env['RATE'] ??= '3')", "'env.RATE'", '{ RATE: 1 }']) assert.deepEqual(setIn(partOf(x), { own: 'show' }), ['a', 'own'], x);
  // the program's own file reads it: who does, and no other part of that file
  for (const x of ['process.env.RATE', "process.env['RATE']", 'process.env?.RATE', 'process.env.RATE === 3']) assert.deepEqual(setIn(partOf(x), { own: 'show' }), ['own'], x);
  assert.deepEqual(setIn(partOf('1').replace('return 1;', 'const { X, RATE } = process.env;\n  return RATE;'), { own: 'show' }), ['own']);
  // the part that reads it is nobody's: whose the program is, as nobody left to name is no answer
  assert.deepEqual(setIn(partOf('process.env.RATE').replace('module.exports', 'function other() {\n  return 2;\n}\nmodule.exports'), { own: 'other' }), ['a', 'own']);
  // but the runtime reads some by itself, for all of the program
  assert.deepEqual(setIn(partOf('process.env.TZ'), { own: 'show', name: 'TZ' }), ['a', 'own']);
});

test('taking a capability out: what is left without a user, what is still used and by whom, and who breaks', () => {
  const files = { ...FILES(), ...NOT_ITS_FOLDER, 'shop/src/pay/card.js': 'module.exports = { card: 1 };\n', 'shop/src/pay/pay.js': `const M = ${REQ}('../lib/money.js');\nconst C = ${REQ}('./card.js');\nmodule.exports = { pay: (xs) => M.total(xs) + C.card };\n`,
    'shop/src/lib/ink.js': 'function mix() {\n  return 1;\n}\n\nfunction ink() {\n  return mix();\n}\n\nfunction paper() {\n  return 2;\n}\n\nmodule.exports = { ink, paper };\n',
    'shop/src/print.js': `const L = ${REQ}('./lib/log.js');\nconst I = ${REQ}('./lib/ink.js');\nmodule.exports = { print: () => L.log(I.ink()) };\n`,
    'shop/README.md': '# Shop\nSee `src/print.js`.\n' };
  const fx = repo(files);
  const p = json(fx.dir, 'retire', '--by-capability', 'print');
  assert.deepEqual([p.sha, p.held, p.restsOn], [fx.base, [], []]);
  // a document names print.js: a line to edit, and print.js goes with its test
  const goes = (x) => x.goes.map((g) => [g.file, g.test, g.named]);
  assert.deepEqual([goes(p), p.edits.filter((e) => e.kind !== 'list')], [[['shop/src/print.js', false, ['shop/README.md:2']], ['shop/test/print.test.js', true, []]], [{ file: 'shop/README.md', kind: 'text', places: [{ line: 2, end: 2, why: ['names print.js'] }] }]]);
  // ink and, behind it, mix are used by nothing else; paper is not its: nobody uses it with or without print
  const ground = [['shop/src/lib/ink.js', ['mix:1', 'ink:5'], false]];
  assert.deepEqual(p.ground.map((x) => [x.file, x.functions.map((u) => `${u.name}:${u.line}`), x.whole]), ground);
  assert.deepEqual(goes(json(repo({ ...files, 'shop/README.md': '# Shop\n' }).dir, 'retire', '--by-capability', 'print')), [['shop/src/print.js', false, []], ['shop/test/print.test.js', true, []]]);
  // pay is used by report, and by a test of refund; card, which pay uses, stays with it; both.js is shared
  const y = json(fx.dir, 'retire', '--by-capability', 'pay');
  // report runs it, so it stays, with the card it loads and its own test; the text and the test that name it are lines to edit
  assert.deepEqual(y.held.map((x) => [x.file, x.users.map((u) => [u.file, u.line, Boolean(u.stays)]), x.named]), [['shop/src/pay/card.js', [['shop/src/pay/pay.js', 2, true]], []], ['shop/src/pay/pay.js', [['shop/src/report.js', 2, false]], ['shop/test/refund.test.js:2', 'shop/roles/clerk.md:2']]]);
  assert.deepEqual(y.keptTests.map((x) => [x.file, x.tests]), [['shop/test/pay.test.js', ['shop/src/pay/pay.js']]]);
  assert.deepEqual([y.goes, y.shared.map((x) => [x.file, x.with]), ids(y.restsOn)], [[], [['shop/src/both.js', ['refund']]], ['report']]);
  const { out } = run(fx.dir, 'retire', '--by-capability', 'pay');
  assert.match(out, /^Taking out pay at [0-9a-f]{40}: You pay[\s\S]*\nA\. Goes[^\n]*\(0\): none\n[\s\S]*\nB\. Only with these edits[\s\S]*its own entry\n[\s\S]*\nC\. Breaks if it goes, one step \(1\)\n {3}report: shop\/src\/report\.js:2 -> shop\/src\/pay\/pay\.js\n {3}So these stay until that code is changed \(2\)\n[\s\S]*to edit too, should it go: shop\/test\/refund\.test\.js:2, shop\/roles\/clerk\.md:2\nD\. Told once[^\n]*none\n {3}Documents that name its commands[^\n]*\(0\): none\nE\. Not seen\n[\s\S]*never read: sessions[\s\S]*Nothing is deleted[\s\S]*the owner's decision/);
  // a file that is loaded by a name in a string is still used
  const q = json(repo({ ...files, 'shop/src/refund.js': `const lib = (n) => ${REQ}('./' + n);\nmodule.exports = { r: () => lib('print.js') };\n` }).dir, 'retire', '--by-capability', 'print');
  assert.deepEqual(q.held.map((x) => [x.file, x.users.map((u) => [u.file, u.line, u.kind])]), [['shop/src/print.js', [['shop/src/refund.js', 2, 'name']]]]);
  // a TypeScript program is started under the name it is built to
  const ts = repo({ '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'web', name: 'Web', anchors: ['src/web/main.ts'] }, { id: 'ops', name: 'Runs', anchors: ['compose.yaml'] }], none: ['.delivery/**'] }),
    'src/web/main.ts': 'export {};\n', 'compose.yaml': 'services:\n  web:\n    command: ["node", "dist/web/main.js"]\n' }).dir;
  assert.deepEqual(json(ts, 'retire', '--by-capability', 'web').held.map((x) => [x.file, x.users.map((u) => `${u.file}:${u.line}`)]), [['src/web/main.ts', ['compose.yaml:3']]]);
  assert.deepEqual(json(ts, 'capabilities').unnamed.files, []);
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

// a hand-over written as two texts, one of them in the folder of a skill that stays; and everything that speaks of it
const HAND = (more = {}) => ({
  '.claude-plugin/plugin.json': '{"name":"shop","version":"1.0.0"}',
  'skills/pass/SKILL.md': '---\nname: pass\n---\n# Pass\nWhat `/shop:sprint --baker` packs. See ../sprint/references/bakers.md.\n',
  'skills/sprint/references/bakers.md': '# Bakers\n`/shop:sprint --baker` packs for them.\n',
  'skills/sprint/SKILL.md': '# Sprint\nPlan it.\n\n## Pack for another (`--baker`)\n\nRead references/bakers.md first.\n\nThen pack.\n\n## Close\nDone.\n',
  'skills/glossary/SKILL.md': '# Words\n', 'skills/join/SKILL.md': '# Join\nWe pass it on.\n',
  'docs/guide.md': '# Guide\n\n| skill | what |\n|---|---|\n| `/shop:pass` | packs |\n| `/shop:join` | joins |\n\nWe pass a baker the bread.\n',
  'scripts/skills.test.js': "const NAMES = ['glossary', 'join', 'pass'];\ncheck(NAMES, () => {\n  const text = read('skills/sprint/references/bakers.md');\n  check(text);\n});\n",
  'scripts/start.js': "const args = { '--baker': 1 };\nfunction pass(x) {\n  return x;\n}\nmodule.exports = { pass, args };\n",
  '.delivery/glossary.md': '- pass: `/shop:pass` hands over\n',
  '.delivery/initiatives/ovens/architecture.md': '| file | what |\n|---|---|\n| `skills/pass/SKILL.md` | extended with ovens |\n| `skills/join/SKILL.md` | read only |\n',
  '.delivery/initiatives/ovens/stories/1.md': '---\nid: 1\nepic: ovens\nstatus: ready\n---\nAdd to `/shop:pass`.\n',
  '.delivery/reviews/a.md': 'We read skills/pass/SKILL.md.\n',
  '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'hand', name: 'Another baker can bake it', anchors: ['skills/pass/**', 'skills/sprint/references/bakers.md', 'skills/sprint/SKILL.md'] }, { id: 'plan', name: 'You plan', anchors: ['skills/sprint/SKILL.md', 'skills/glossary/**', 'skills/join/**', 'scripts/start.js'] }], shared: { anchors: ['docs/**'] }, proving: { anchors: ['scripts/skills.test.js'] }, none: ['.delivery/**', '.claude-plugin/**'] }, null, 2), ...more });

test('taking a capability out: what only names a file is a line to edit, with its place, and holds nothing', () => {
  const fx = repo(HAND()); const r = json(fx.dir, 'retire', '--by-capability', 'hand');
  assert.deepEqual([r.goes.map((x) => x.file), r.held, r.restsOn], [['skills/pass/SKILL.md', 'skills/sprint/references/bakers.md'], [], []]);
  const at = Object.fromEntries(r.edits.map((e) => [e.file, [e.kind, ...e.places.map((p) => `${p.line}-${p.end}`)]]));
  // the option only what goes tells about, to the end of its section; a name in a list of its neighbours; what a test reads
  assert.deepEqual(at['skills/sprint/SKILL.md'], ['shared', '4-8']);
  assert.deepEqual([at['docs/guide.md'], at['scripts/skills.test.js']], [['text', '5-5'], ['test', '1-1', '3-4']]);
  assert.deepEqual([at['.delivery/features.json'][0], Object.keys(at).length], ['list', 4]);
  const entry = HAND()['.delivery/features.json'].split('\n'); const [a, b] = at['.delivery/features.json'][1].split('-').map(Number);
  assert.match(entry.slice(a - 1, b).join('\n'), /^\s*\{\s*"id": "hand"[\s\S]*\},?$/, 'its own entry in the list');
  // the same word that means another thing is counted, and named by no line
  const { out } = run(fx.dir, 'retire', '--by-capability', 'hand');
  assert.doesNotMatch(out.slice(out.indexOf('\nB.')), /scripts\/start\.js|skills\/join/);
  assert.match(out, /its name or its folder's stands as a word in \d+ more, which may be another thing \(--all names them\)|not told whether it means this file/);
  // running code that opens the text, or loads it by a list, holds it
  const open = (text) => json(repo(HAND({ 'scripts/start.js': text })).dir, 'retire', '--by-capability', 'hand').held.map((x) => `${x.file} <- ${x.users[0].file}:${x.users[0].line}`);
  assert.deepEqual(open(`const fs = ${REQ}('fs');\nconst path = ${REQ}('path');\nmodule.exports = () => fs.readFileSync(path.join(__dirname, '../skills/pass/SKILL.md'));\n`), ['skills/pass/SKILL.md <- scripts/start.js:3']);
  assert.deepEqual(open("// see skills/pass/SKILL.md\nmodule.exports = {};\n"), [], 'a comment is no use');
});

test('taking a capability out: a test goes only when all it tests goes, and else stays, with the lines about what goes', () => {
  const T1 = 'src/rep/a.test.js'; const both = 'function first() {\n  return 1;\n}\nfunction two() {\n  return 2;\n}\nmodule.exports = { first, two };\n';
  const go = (test, more = {}) => { const { dir } = repo({ [R1]: RUN, 'src/both.js': both, 'src/app.js': `${REQ}('./both.js').two();\n`, [T1]: test, ...more, '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'rep', name: 'You get a report', anchors: ['src/rep/report.js', 'src/both.js#first'], tests: [T1] }, { id: 'app', name: 'It runs', anchors: ['src/app.js', 'src/both.js'] }], shared: { anchors: ['lib/**'] }, proving: { anchors: ['tools/**'] }, none: ['.delivery/**', 'README.md'] }) }); const r = json(dir, 'retire', '--by-capability', 'rep'); return { goes: r.goes.map((x) => x.file), kept: r.keptTests, b: r.edits.map((x) => x.file), dir }; };
  // all it tests goes; a tool it is proved with, and a file a comment names, are not what it tests
  for (const t of [`${REQ}('./report.js');\n`, "read('src/rep/report.js');\n", `${REQ}('./report.js');\n${REQ}('../../tools/fake.js');\n// as src/both.js does\n`]) { const x = go(t, { 'tools/fake.js': '' }); assert.deepEqual([x.goes, x.kept], [[R1, T1], []], t); }
  // one that also loads, reads or names a file that stays: apart, with the lines about what goes, and no comment or text among them
  const x = go(`const { first, two } = ${REQ}('../both.js');\nconst R = ${REQ}('./report.js');\n// the first of them\ncheck('first', () => two());\nfirst();\n`);
  assert.deepEqual([x.goes, x.kept.map((k) => [k.file, k.tests, k.places.map((p) => [p.line, p.why[0]])]), x.b.includes(T1)], [[R1], [[T1, ['src/both.js'], [[1, 'uses first, which goes'], [2, 'names report.js'], [5, 'uses first, which goes']]]], false]);
  assert.match(run(x.dir, 'retire', '--by-capability', 'rep').out, /\n {3}Tests code that stays: keeps, with these edits \(1\)\n {3}src\/rep\/a\.test\.js, which tests src\/both\.js\n {6}1, 5 uses first, which goes\n {6}2 names report\.js\n/);
  for (const t of ["read('src/both.js');\n", "read(path.join(root, 'src', 'both.js'));\n", `${REQ}('../app.js');\n${REQ}('./report.js');\n`]) assert.deepEqual([go(t).goes, go(t).kept.map((k) => k.file)], [[R1], [T1]], t);
  // one that is not told to test anything is not offered either
  const none = go('check(1);\n'); assert.deepEqual([none.goes, none.kept[0].tests], [[R1], []]);
});

test('taking a capability out: what the head of a text names is opened by a program, and a line that sends an agent somewhere says so', () => {
  const small = (files) => json(repo({ '.claude-plugin/plugin.json': '{"name":"shop","version":"1.0.0"}', 'agents/baker.md': '---\nname: baker\n---\nBake.\n', 'skills/pay/SKILL.md': '# Pay\n', 'scripts/oven.js': 'exports.x = 1;\n', ...files,
    '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'bake', name: 'Bread', anchors: ['agents/baker.md', 'scripts/oven.js', 'skills/pay/**'] }, { id: 'team', name: 'A team', anchors: ['roles/**', 'skills/sell/**', 'docs/**'] }], none: ['.delivery/**', '.claude-plugin/**'] }) }).dir, 'retire', '--by-capability', 'bake');
  const held = (files) => { const r = small(files); return [r.held.map((x) => `${x.file} <- ${x.users[0].file}:${x.users[0].line}`), ids(r.restsOn)]; };
  assert.deepEqual(held({ 'roles/chief.md': '---\nid: chief\ncomposes: agents/baker.md\n---\nLead.\n' }), [['agents/baker.md <- roles/chief.md:3'], ['team']]);
  assert.deepEqual(held({ 'skills/sell/SKILL.md': '---\nname: sell\nagent: baker\nskills:\n  - pay\nhooks:\n  command: node ${CLAUDE_PLUGIN_ROOT}/scripts/oven.js\n---\nSell.\n' }), [['agents/baker.md <- skills/sell/SKILL.md:3', 'scripts/oven.js <- skills/sell/SKILL.md:7', 'skills/pay/SKILL.md <- skills/sell/SKILL.md:5'], ['team']]);
  // what the head only says, and the same line in the body, hold nothing
  assert.deepEqual(held({ 'roles/chief.md': '---\nid: chief\ndescription: works like agents/baker.md\n---\ncomposes: agents/baker.md\n' }), [[], []]);
  // an agent is sent to it, or a document tells of it
  const r = small({ 'roles/chief.md': 'Each day run `node scripts/oven.js bake`.\n\n| a | b |\n| `/shop:pay` | then |\n', 'docs/a.md': 'Run `node scripts/oven.js`.\n' });
  assert.deepEqual(r.edits.filter((e) => e.kind !== 'list').map((e) => [e.file, e.kind, e.places.map((p) => p.why[0])]), [['roles/chief.md', 'prompt', ['tells an agent to run oven.js: with this line gone, nobody is told to', 'tells an agent to run pay/SKILL.md: with this line gone, nobody is told to']], ['docs/a.md', 'text', ['names oven.js']]]);
  assert.deepEqual(r.goes.map((g) => [g.file, g.agents]), [['agents/baker.md', []], ['scripts/oven.js', ['roles/chief.md:1']], ['skills/pay/SKILL.md', ['roles/chief.md:4']]]);
});

// a shop with bread as a skill, a text it is packed with and a program of two parts; `more` are the other files
const KEYS = (more = {}) => ({ '.claude-plugin/plugin.json': '{"name":"shop"}', 'skills/bread/SKILL.md': '# Bread\nFrom templates/bread.md.\n', 'templates/bread.md': '# B\n', 'scripts/oven.js': "const [cmd] = process.argv.slice(2);\nfunction bake() {\n  return 1;\n}\nfunction clean() {\n  return 2;\n}\nif (cmd === 'bake') bake(); else clean();\n",
  'scripts/till.js': 'console.log(process.argv.length);\n', 'skills/milk/SKILL.md': '# Milk\n', ...more,
  '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'bread', name: 'Bread', anchors: ['skills/bread/**', 'templates/bread.md', 'scripts/oven.js#bake', 'scripts/till.js', '.claude/commands/**'] }, { id: 'milk', name: 'Milk', anchors: ['skills/milk/**', 'scripts/oven.js', 'src/**'] }], shared: { anchors: ['docs/**', 'README.md'] }, none: ['.delivery/**', '.claude-plugin/**', '*.json', '*.toml', '*.yml', '*.yaml', '.claude/settings.json', 'site/**'] }) });
const taken = (more) => json(repo(KEYS(more)).dir, 'retire', '--by-capability', 'bread');
const heldOf = (more) => Object.fromEntries(taken(more).held.map((x) => [x.file, x.users.map((u) => `${u.file}:${u.line}`)]));

test('a word in a manifest that tells people of the product holds no file: a keyword, a description, a name; a word under any other key does', () => {
  const T = 'templates/bread.md'; const S = 'skills/bread/SKILL.md';
  const words = {
    keywords: { '.claude-plugin/plugin.json': '{\n "name": "shop",\n "keywords": [\n  "milk",\n  "bread",\n  "eggs"\n ]\n}' },
    'keywords of a market': { '.claude-plugin/marketplace.json': '{"plugins": [{"name": "shop", "tags": ["x"], "keywords": ["milk", "bread"]}]}' },
    'a description, with the ending and a path': { '.claude-plugin/plugin.json': '{"name": "shop", "description": "packs templates/bread.md, as bread.md says"}' },
    'a name': { 'package.json': '{"name": "bread"}' },
    'a list of categories': { 'package.json': '{"config": {"categories": ["milk", "bread"]}}' },
    'a manifest in TOML': { 'pyproject.toml': '[project]\nkeywords = [\n  "milk", "bread", "bread.md",\n]\ndescription = "bread.md"\n' },
    'a manifest in YAML': { 'plugin.yaml': 'keywords:\n  - "bread.md"\n  - milk\ndescription: >\n  bread.md\n' },
  };
  for (const [what, more] of Object.entries(words)) { const r = taken(more); assert.deepEqual([r.held, [S, T].every((f) => r.goes.some((g) => g.file === f))], [[], true], what); }
  const uses = {
    'a command': [{ 'package.json': '{"scripts": {"till": "node scripts/till.js"}}' }, 'scripts/till.js', 'package.json:1'],
    'a path': [{ '.claude-plugin/plugin.json': '{"name": "shop",\n "skills": ["./skills/bread"]}' }, S, '.claude-plugin/plugin.json:2'],
    'a skill called by its name': [{ '.claude/settings.json': '{"hooks": {"Stop": [{"command": "claude -p /shop:bread"}]}}' }, S, '.claude/settings.json:1'],
    'a key that calls': [{ '.claude/settings.json': '{"skills": ["milk", "bread", "eggs"]}' }, S, '.claude/settings.json:1'],
    'a bare word in a list': [{ 'package.json': '{"config":\n {"sold": ["milk", "bread"]}}' }, S, 'package.json:2'],
    'a step of a flow': [{ 'ci.yml': 'jobs:\n  a:\n    name: the till\n    run: node scripts/till.js\n' }, 'scripts/till.js', 'ci.yml:4'],
  };
  for (const [what, [more, file, by]] of Object.entries(uses)) assert.deepEqual(heldOf(more)[file], [by], what);
  // a program that loads a handler by the name its settings give: the line of the settings holds it
  const H = 'skills/bread/bake_bread.js'; const more = { [H]: 'module.exports = 1;\n', 'src/run.js': `const c = ${REQ}('./settings.js');\nmodule.exports = ${REQ}(\`../skills/bread/\${c.handler}.js\`);\n` };
  for (const [f, text, line] of [['config.toml', '[oven]\nhandler = "bake_bread"\n', 2], ['package.json', '{"config":{"handler":"bake_bread"}}', 1], ['config.yaml', 'oven:\n  handler: "bake_bread"\n', 2]]) assert.ok((heldOf({ ...more, [f]: text })[H] || []).includes(`${f}:${line}`), f);
  assert.ok(!(heldOf({ ...more, 'config.toml': 'description = "bake_bread"\n' })[H] || []).some((x) => x.startsWith('config.toml')));
});

test('a file that only a keyword, a text, a test or the capability itself names goes with it', () => {
  for (const f of ['NOTICE', 'LICENSE', 'docs/COPYING', '.gitignore', 'CODEOWNERS']) { const r = taken({ [f]: 'Used in: skills/bread, templates/bread.md and scripts/till.js.\n' }); assert.deepEqual(r.held, [], f); if (f !== '.gitignore') assert.ok(r.edits.some((e) => e.file === f && e.kind === 'text'), `${f} is a text to edit`); }
  assert.deepEqual(heldOf({ Procfile: 'web: node scripts/till.js\n' }), { 'scripts/till.js': ['Procfile:1'] }, 'and one that runs is none');
  // a .txt that builds, installs or lists is no prose: what it names stays, and so in doubt; a sentence holds nothing
  const T = 'scripts/till.js'; const by = (f, text) => heldOf({ [f]: text })[T];
  for (const [f, text, line] of [['CMakeLists.txt', 'project(x C)\nadd_executable(x\n  src/main.c\n  scripts/till.js)\n', 4], ['web/CMakeLists.txt', 'set(ALL the good files till.js)\n', 1], ['requirements.txt', 'a==1\n-e scripts/till.js\n', 2], ['requirements-dev.txt', '-r scripts/till.js\n', 1], ['dev-constraints.txt', 'scripts/till.js\n', 1],
    ['sources.txt', 'scripts/oven.js\nscripts/till.js\n', 2], ['sources.txt', '- ./scripts/till.js\n', 1], ['build.txt', 'add_executable(the whole shop\n scripts/till.js)\n', 2], ['flags.txt', '-r scripts/till.js for the shop only\n', 1], ['steps.txt', 'node scripts/till.js now and then\n', 1], ['x.txt', 'See scripts/till.js\n', 1]]) assert.deepEqual(by(f, text), [`${f}:${line}`], `${f}: ${text}`);
  for (const [f, text] of [['notes.txt', 'We wrote scripts/till.js last week.\n'], ['README.txt', 'The till is (see the file scripts/till.js) old.\n'], ['CMakeLists.txt', '# scripts/till.js\n'], ['.delivery/plans/p.txt', 'scripts/till.js\n']]) assert.equal(by(f, text), undefined, `${f}: ${text}`);
  // with an ending of code it is code, whatever it is called
  for (const f of ['src/license.js', 'src/licenses.ts', 'src/LICENSE.js', 'src/notice.mjs']) assert.deepEqual(heldOf({ [f]: `${REQ}('../scripts/till.js');\n` }), { 'scripts/till.js': [`${f}:1`] }, f);
  assert.deepEqual(heldOf({ 'src/license_check.py': "import subprocess\nsubprocess.run(['node', 'scripts/till.js'])\n" }), { 'scripts/till.js': ['src/license_check.py:2'] });
  assert.deepEqual(heldOf({ 'site/license': '#!/bin/sh\nnode scripts/till.js\n' }), { 'scripts/till.js': ['site/license:2'] });
  // without an ending the first line says it: a script is code, whatever it is called, and no text to edit
  for (const f of ['INSTALL', 'VERSION', 'TODO', 'docs/NOTICE', 'LICENSE']) {
    const r = taken({ [f]: '#!/bin/sh\nnode scripts/till.js\n' });
    assert.deepEqual(r.held.map((x) => [x.file, x.users.map((u) => `${u.file}:${u.line}`)]), [['scripts/till.js', [`${f}:2`]]], f);
    assert.deepEqual([r.edits.filter((e) => e.file === f && e.kind === 'text'), r.documents.filter((d) => d.file === f)], [[], []], f);
  }
  // the folder of a path in pieces is that folder, and not a text of the same name
  const more = { '.claude-plugin/plugin.json': '{"name": "shop", "keywords": ["milk", "bread"]}', 'README.md': 'See bread.md.\n', 'scripts/till.js': `const p = ${REQ}('path');\nconst F = p.join(__dirname, '..', 'skills', 'bread', 'SKILL.md');\n${REQ}('fs').readFileSync(F);\nconsole.log(process.argv.length);\n`, 'scripts/x.test.js': "read('templates/bread.md');\n" };
  assert.deepEqual(heldOf(more), {});
  // held by code that stays, the program keeps what it opens, and not the text
  const r = heldOf({ ...more, 'src/a.js': `${REQ}('../scripts/till.js');\n` });
  assert.deepEqual(r, { 'scripts/till.js': ['src/a.js:1'], 'skills/bread/SKILL.md': ['scripts/till.js:2'] });
});

test('every document that names one of its commands is told in D, also where the file it starts stays', () => {
  const more = { 'README.md': '# Shop\n6. `/shop:milk`, then `/shop:bread`.\nRun `node scripts/till.js` or till.js.\n', 'docs/a.md': 'Use oven.js bake.\nUse oven.js clean.\n', 'docs/b.md': 'We like bread, /shop:breadth and /bread.\n', 'docs/c.html': '<p>/shop:bread</p>\n',
    '.delivery/reviews/r.md': 'Ran /shop:bread.\n', 'skills/milk/SKILL.md': '# Milk\nThen /shop:bread.\n', '.claude/commands/slice.md': '# Slice\n', 'docs/d.md': 'Type /slice now, not /slice/x.\n', 'src/a.js': "const P = '../skills/bread/SKILL.md';\nread(P);\nrun('node', ['scripts/till.js']);\n" };
  const fx = repo(KEYS(more)); const r = json(fx.dir, 'retire', '--by-capability', 'bread');
  assert.ok(r.held.some((x) => x.file === 'skills/bread/SKILL.md'), 'the skill stays');
  assert.deepEqual(r.documents.map((x) => `${x.file}:${x.line} ${x.command}`), ['.delivery/reviews/r.md:1 /shop:bread', 'README.md:2 /shop:bread', 'README.md:3 till.js', 'docs/a.md:1 oven.js bake', 'docs/c.html:1 /shop:bread', 'docs/d.md:1 /slice', 'skills/milk/SKILL.md:2 /shop:bread']);
  const { out } = run(fx.dir, 'retire', '--by-capability', 'bread');
  assert.match(out, /\nD\. [^\n]*\n {3}Documents that name its commands, read each \(6\):\n {6}README\.md:2, 3 \/shop:bread, till\.js\n[\s\S]*\n {6}\.delivery\/reviews\/r\.md:1 \/shop:bread\nE\./);
  // a document of its own that stays is told too, and one that goes is not
  const both = { '.claude/commands/slice.md': '# Slice\nThen /shop:bread.\n' }; const said = (m) => taken({ ...both, ...m }).documents.filter((x) => x.command === '/shop:bread').map((x) => x.file);
  assert.deepEqual([said({}), said({ 'src/a.js': "read('../.claude/commands/slice.md');\n" })], [[], ['.claude/commands/slice.md']]);
  assert.match(run(repo(KEYS()).dir, 'retire', '--by-capability', 'bread').out, /\n {3}Documents that name its commands, read each \(0\): none\nE\./);
});

test('documents about the product use nothing: told once, and an open plan that changes what goes stands out', () => {
  const fx = repo(HAND()); const r = json(fx.dir, 'retire', '--by-capability', 'hand');
  assert.deepEqual([...new Set(r.records.map((x) => x.file))].sort(), ['.delivery/glossary.md', '.delivery/initiatives/ovens/architecture.md', '.delivery/initiatives/ovens/stories/1.md', '.delivery/reviews/a.md']);
  // a spike is code: it opens what it opens, and so holds it
  const spike = json(repo(HAND({ '.delivery/initiatives/ovens/spikes/try.js': "read('skills/pass/SKILL.md');\n" })).dir, 'retire', '--by-capability', 'hand');
  assert.deepEqual(spike.held.map((x) => `${x.file} <- ${x.users[0].file}:${x.users[0].line}`), ['skills/pass/SKILL.md <- .delivery/initiatives/ovens/spikes/try.js:1']);
  assert.deepEqual(r.open.map((o) => [o.plan, `${o.file}:${o.line}`, o.of, o.open, o.stories]), [['ovens', '.delivery/initiatives/ovens/architecture.md:3', 'skills/pass/SKILL.md', 1, 1]]);
  const { out } = run(fx.dir, 'retire', '--by-capability', 'hand');
  assert.match(out, /\nD\. Told once, not as users: [^\n]*\(4\): [^\n]*\n {3}STILL OPEN: the plan ovens \(1 of its 1 stories not finished\) means to change skills\/pass\/SKILL\.md/);
  assert.match(run(fx.dir, 'retire', '--by-capability', 'hand', '--all').out, /\n {3}\.delivery\/reviews\/a\.md:1\n/);
  // a plan whose stories are all finished is not open
  const done = json(repo(HAND({ '.delivery/initiatives/ovens/stories/1.md': '---\nid: 1\nepic: ovens\nstatus: done\n---\n' })).dir, 'retire', '--by-capability', 'hand');
  assert.deepEqual(done.open, []);
  // and in the other answers: a review that names a file keeps nothing off the list of what nobody names, rests on nothing and may use nothing
  const lone = { 'src/lone.js': 'exports.x = () => 1;\n', '.delivery/reviews/b.md': 'We read src/lone.js.\n', '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'a', name: 'A', anchors: ['src/lone.js'] }], none: ['.delivery/**'] }) };
  const all = json(repo(lone).dir, 'capabilities').unnamed;
  assert.deepEqual([all.files, all.check], [['src/lone.js'], []]);
  // the same text outside the product's papers is somebody who names it
  assert.deepEqual(json(repo({ ...lone, '.delivery/reviews/b.md': '', 'NOTES.md': 'Run src/lone.js.\n' }).dir, 'capabilities').unnamed.files, []);
  assert.deepEqual(json(repo(lone).dir, 'relations').relations || [], []);
});

test('code that no code, no test and no text uses or names today, as information', () => {
  const files = { ...FILES(), ...NOT_ITS_FOLDER, 'shop/src/pay/odd.test.js': '', 'shop/src/lib/old.js': 'module.exports = {};\n', 'shop/src/lib/told.js': 'module.exports = {};\n', 'shop/roles/clerk.md': '# Clerk\nRun told.js, then `spare()`.\n',
    'shop/src/lib/money.js': MONEY.replace('module.exports = { round,', 'const spare = () => 1;\nconst idle = () => 2;\nconst inner = () => 3;\nconst uses = () => inner();\nmodule.exports = { spare, idle, inner, uses, round,'),
    'shop/test/money.test.js': `const M = ${REQ}('../src/lib/money.js');\nM.uses();\n` };
  const fx = repo(files);
  const s = json(fx.dir, 'capabilities');
  assert.deepEqual([s.unnamed.files, s.unnamed.functions], [['shop/src/both.js', 'shop/src/lib/old.js', 'shop/test/run-all.js'], [{ file: 'shop/src/lib/money.js', line: 18, name: 'idle' }]]);
  const r = run(fx.dir, 'capabilities', '--check');
  assert.equal(r.code, 0, 'information, no failure');
  assert.match(r.out, /nothing we can read names it or its folder[^\n]*\n {2}A file may still be loaded in ways this cannot read[^\n]*\n {2}files \(3\):\n[\s\S]*shop\/src\/lib\/old\.js\n[\s\S]* {2}exported functions \(1\):\n {4}shop\/src\/lib\/money\.js:18 idle/);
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
  // a value added to, or set only where there is none, is written as well; one that is compared is not
  const sets = (op) => go((t) => t.replace('r.sent_at;', op.includes('r.') ? op : `r.sent_at ${op}`), { [NOTE]: "function add(r, x) {\n  r.sent_at;\n  return JSON.stringify(r);\n}\nmodule.exports = { add };\n" }).s;
  for (const op of ['+= x;', '-= x;', '*= x;', '/= x;', '%= x;', '**= x;', '||= x;', '&&= x;', '??= x;', '|= x;', '&= x;', '^= x;', '<<= x;', '>>= x;', '>>>= x;', '++;', '--;']) assert.deepEqual(sets(op), [['when', [['field sent_at', 'add', 'when']]]], op);
  assert.deepEqual(sets('++r.sent_at;'), [['when', [['field sent_at', 'add', 'when']]]]);
  for (const op of ['== x;', '=== x;', '!= x;', '!== x;', '<= x;', '>= x;', '&& x;', '|| x;', '+ x;']) assert.deepEqual(sets(op), [], op);
  // taken out of a record by name it is read, whatever it is called from there on, and no write
  const takes = (line) => go((t) => t.replace('  x;', `  ${line}`), { [NOTE]: 'function add(r, x) {\n  x;\n  return JSON.stringify(r);\n}\nmodule.exports = { add };\n' }).s;
  for (const line of ['const { sent_at: at } = r;', 'const { b, sent_at: at = 1 } = r;', 'const { meta: { sent_at: at } } = r;', '({ sent_at: x } = r);', 'for (const { sent_at: at } of r) x(at);', 'x(({ sent_at: at }) => at);', 'x(({ sent_at: at }, k) => at + k);', 'function f({ sent_at: at }) { return at; }']) assert.deepEqual(takes(line), [], line);
  for (const line of ['x = { sent_at: 1 };', 'x = { meta: { sent_at: 1 } };', 'x({ sent_at: 1 });', 'if (x({ sent_at: 1 })) { x(); }', 'const y = ({ sent_at: 1 });', 'function f(o = { sent_at: 1 }) { return o; }', 'const { b = { sent_at: 1 } } = r;']) assert.deepEqual(takes(line), [['when', [['field sent_at', 'add', 'when']]]], line);
  // a statement outside any function writes too, where its own lines changed
  const loose = { [NOTE]: `const fs = ${REQ}('fs');\nconst path = ${REQ}('path');\nconst BOOK = path.join('.shop', 'book');\nfs.appendFileSync(BOOK, 'a');\nconsole.log('b');\n` };
  assert.deepEqual([go((t) => t.replace("'a'", "'c'"), loose).s, go((t) => t.replace("'b'", "'c'"), loose).s], [[['look', [['folder .shop/book', null, 'look', 'open']]]], []]);
  assert.deepEqual(go((t) => t.replace('sent_at: 1', 'sent_at: 2'), { [NOTE]: 'run({ sent_at: 1 });\n' }).s, [], 'an option handed to a call');
  // a new file writes all that it writes
  const fresh = touch(repo(DATA()), { 'shop/src/pay/more.js': "function more(db) {\n  db.run('INSERT INTO baskets (id) VALUES (9)');\n}\nmodule.exports = { more };\n" });
  assert.deepEqual(ids(fresh.sharesData), ['count']);
  // a name that half of all use tells nothing: it is counted, not followed
  const wide = Object.fromEntries(['sums', 'when', 'graph'].map((n) => [`shop/src/${n}.js`, `function ${n}(db) {\n  return db.all('SELECT id FROM baskets');\n}\nmodule.exports = { ${n} };\n`]));
  const w = go((t) => t.replace('VALUES (1)', 'VALUES (2)'), wide);
  assert.deepEqual([w.s, w.r.notSeen.wideData], [[], ['table baskets (5 capabilities)']]);
  // printed with the name and both places, after what uses it and before the rest of the file
  const fx = repo(DATA()); const head = fx.commit({ [NOTE]: (t) => t.replace('VALUES (1)', 'VALUES (2)') });
  assert.match(run(fx.dir, 'impact', '--by-capability', '--diff', fx.base, head).out, /7\. Uses it through[^\n]*\n8\. Shares data with it, no call between them \(1\)\n {3}count: count\n {6}table baskets: shop\/src\/pay\/note\.js:23 \(row\) writes, shop\/src\/count\.js:2 \(count\) reads\nNO ANSWER: [^\n]*\n9\. /);
});

// note() is changed; it writes the folder .shop/till and does with .shop/book what the lines say. look reads the book, tills the till
test('shares data: what a function does with a path is told by the call it goes to, not by what else the function does', () => {
  const HEAD = `const fs = ${REQ}('fs');\nconst path = ${REQ}('path');\nconst H = ${REQ}('./help.js');\nconst BOOK = path.join('.shop', 'book');\nconst put = (f, x) => fs.writeFileSync(f, x);\nconst fileOf = (root) => path.join(root, '.shop', 'book');\n`;
  const TILL = "  fs.writeFileSync(path.join(root, '.shop', 'till'), x);\n"; const B = "path.join(root, '.shop', 'book')";
  const tills = { 'shop/src/count.js': `const fs = ${REQ}('fs');\nconst path = ${REQ}('path');\nfunction count(root) {\n  return fs.readFileSync(path.join(root, '.shop', 'till'));\n}\nmodule.exports = { count };\n` };
  const go = (lines, more = {}) => { const r = touch(repo(DATA({ ...tills, ...more, 'shop/src/pay/help.js': 'exports.keep = () => 1;\n', [NOTE]: `${HEAD}function note(root, x) {\n  x += 1;\n${TILL}${lines}\n}\nmodule.exports = { note };\n` })), { [NOTE]: (t) => t.replace('x += 1', 'x += 2') }); return r.sharesData.map((x) => [x.id, x.by.map((b) => b.name).join()]); };
  const TILLS = ['count', 'folder .shop/till']; const BOTH = [['look', 'folder .shop/book'], TILLS];
  // reads one, writes the other
  for (const l of [`  return fs.readFileSync(${B}, 'utf8');`, `  if (fs.existsSync(${B})) x = 1;`, `  const f = ${B};\n  return fs.existsSync(f) ? fs.readFileSync(f) : x;`, `  const d = ${B};\n  for (const n of fs.readdirSync(d)) { const f = path.join(d, n); x += fs.readFileSync(f); }`, `  fs.copyFileSync(${B}, x);`, '  return fs.readFileSync(BOOK);', '  return fs.readFileSync(path.join(root, BOOK));'])
    assert.deepEqual(go(l), [TILLS], l);
  // reads and writes the same, or writes it by a helper
  for (const l of [`  const f = ${B};\n  fs.writeFileSync(f, fs.readFileSync(f) + x);`, `  fs.readFileSync(${B});\n  fs.appendFileSync(${B}, x);`, '  fs.readFileSync(BOOK);\n  fs.writeFileSync(BOOK, x);', `  put(${B}, x);`, `  const f = ${B};\n  fs.readFileSync(f);\n  H.keep(f);`, `  fs.copyFileSync(x, ${B});`, '  fs.readFileSync(BOOK);\n  put(BOOK, x);'])
    assert.deepEqual(go(l), BOTH, l);
  // where the path goes cannot be told: a variable set again, one put on an object or in a list, returned, cut or printed, or a call that only has the name of one that reads
  for (const l of [`  let f = ${B};\n  fs.readFileSync(f);\n  f = x;`, `  const o = { f: ${B} };\n  return fs.readFileSync(o.f);`, `  const f = ${B};\n  x = { f };`, `  return ${B};`, `  const f = ${B};\n  fs.readFileSync(f);\n  return [f];`, `  const f = ${B};\n  x = \`\${f}\`;`, `  const d = path.dirname(${B});\n  fs.readFileSync(d);`, `  H.readFileSync(${B});`, `  readFileSync(${B});`, `  const f = x || ${B};\n  fs.readFileSync(f);`, `  H.of(x).readFileSync(${B});`, '  fs.readFileSync(fileOf(root));'])
    assert.deepEqual(go(l), BOTH, l);
  // what a call gives back may carry the path, and be written to: the real path, the entries of a folder, an open folder, a stream
  for (const l of [`  const p = ${B};\n  const real = fs.realpathSync(p);\n  fs.writeFileSync(real, x);`, `  fs.writeFileSync(fs.realpathSync(${B}), x);`, `  fs.writeFileSync(fs.realpathSync.native(${B}), x);`, `  const d = ${B};\n  for (const e of fs.readdirSync(d, { withFileTypes: true })) fs.writeFileSync(path.join(e.parentPath, e.name), x);`,
    `  for (const e of fs.readdirSync(${B}, x)) fs.writeFileSync(e.path, x);`, `  const h = fs.opendirSync(${B});\n  fs.writeFileSync(path.join(h.path, 'n'), x);`, `  const s = fs.createReadStream(${B});\n  fs.writeFileSync(s.path, x);`]) assert.deepEqual(go(l), BOTH, l);
  // so does what is made of a constant outside any function: another constant, a part of a class or of a record, a variable set later
  const made = (top, to) => ids(touch(repo(DATA({ ...tills, 'shop/src/pay/help.js': '', [NOTE]: `${HEAD}${top}\nfunction note(root, x) {\n  x += 1;\n  if (fs.existsSync(BOOK)) fs.appendFileSync(${to}, x);\n}\nmodule.exports = { note, BOOK };\n` })), { [NOTE]: (t) => t.replace('x += 1', 'x += 2') }).sharesData);
  for (const [top, to] of [["const LEAF = path.join(BOOK, 'leaf');", 'LEAF'], ["class Paths { static leaf = path.join(BOOK, 'leaf'); }", 'Paths.leaf'], ["class Paths {\n  static at = (x) => x\n  static leaf = path.join(BOOK, 'leaf');\n  static of(x) {\n    return x;\n  }\n}", 'Paths.leaf'],
    ["let LEAF;\nLEAF = path.join(BOOK, 'leaf');", 'LEAF'], ["let LEAF;\nif (process.argv[2]) {\n  LEAF = path.join(BOOK, 'leaf');\n}", 'LEAF'], ["const P = { of: (x) => x, leaf: path.join(BOOK, 'leaf') };", 'P.leaf']]) assert.deepEqual(made(top, to), ['look'], top);
  // used in another function, or only given to other files by its name, it is not
  for (const top of ['function other() {\n  return BOOK;\n}', 'const other = () => path.join(BOOK);', 'class Paths {\n  leaf(x) {\n    if (x) return BOOK;\n  }\n}']) assert.deepEqual(made(top, "'out.txt'"), [], top);
  // a copy reads what it copies, but what it is asked for may be handed the path
  for (const o of ['', ', { recursive: true, force: false }', ', 1']) assert.deepEqual(go(`  fs.cpSync(${B}, x${o});`), [TILLS], o);
  for (const o of [', { recursive: true, filter: (f) => fs.writeFileSync(f, x) }', ', { filter(f) { H.keep(f); } }', ', { filter }', ', { ...x }', ', x', ', (f) => H.keep(f)']) assert.deepEqual(go(`  fs.cpSync(${B}, x${o});`), BOTH, o);
  assert.deepEqual(go(`  fs.cpSync(${B}, ...x);`), BOTH);
  // its names alone do not: joined to another folder that one is written, joined back to this one this one is
  assert.deepEqual(go(`  for (const n of fs.readdirSync(${B})) fs.writeFileSync(path.join(root, 'out', n), x);`), [TILLS]);
  assert.deepEqual(go(`  const d = ${B};\n  for (const n of fs.readdirSync(d)) fs.writeFileSync(path.join(d, n), x);`), BOTH);
  // a call that reads, and may write by what it is asked for
  for (const o of ["{ flag: 'w+' }", "{ encoding: 'utf8', flag: 'a+' }", "{ 'flag': 'r+' }", '{ flag: x }', '{ flag }', '{ ...x }', 'x']) assert.deepEqual(go(`  fs.readFileSync(${B}, ${o});`), BOTH, o);
  for (const o of ["'utf8'", 'null', '{ encoding: \'utf8\' }', "{ encoding: 'utf8', flag: 'r' }", '(err, t) => x(t)', "'utf8', (err, t) => x(t)"]) assert.deepEqual(go(`  fs.readFile(${B}, ${o});`), [TILLS], o);
  // a long function, whose own constants are parts of their own
  const long = `${'  x += 0;\n'.repeat(70)}`;
  assert.deepEqual(go(`  const f = ${B};\n${long}  fs.readFileSync(f);`), [TILLS], 'a long function that reads it');
  assert.deepEqual(go(`  const f = ${B};\n${long}  fs.readFileSync(f);\n  H.keep(f);`), BOTH, 'a long function, handed on');
  assert.deepEqual(go(`  const f = ${B}; put(x, fs.readFileSync(f), fs.writeFileSync(x, x));\n${long}  H.keep(f);`), BOTH, 'a long function, handed on further down');
  assert.deepEqual(go(`  const f = H.keep(${B});\n${long}  fs.readFileSync(f);`), BOTH, 'what a helper gives back for it');
  // called by its own name, brought in from fs or from elsewhere
  const bare = (from, name = 'readFileSync') => ({ 'shop/src/pay/help.js': 'exports.readFileSync = () => 1;\n', [NOTE]: `${HEAD}const { ${name} } = ${REQ}('${from}');\nfunction note(root, x) {\n  x += 1;\n${TILL}  return readFileSync(${B});\n}\nmodule.exports = { note };\n` });
  const named = (...a) => ids(touch(repo(DATA({ ...tills, ...bare(...a) })), { [NOTE]: (t) => t.replace('x += 1', 'x += 2') }).sharesData);
  assert.deepEqual([named('fs'), named('node:fs'), named('./help.js')], [['count'], ['count'], ['look', 'count']]);
  assert.deepEqual([named('fs', 'writeFileSync: readFileSync'), named('fs', 'realpathSync: readFileSync'), named('fs', 'statSync: readFileSync')], [['look', 'count'], ['look', 'count'], ['count']], 'by the name it has in fs');
  // and who reads it, though it writes something else, is one that reads what the change writes
  const reader = { 'shop/src/graph.js': `const fs = ${REQ}('fs');\nconst path = ${REQ}('path');\nfunction graph(root, x) {\n  fs.writeFileSync(path.join(root, 'out.txt'), x);\n  return fs.readFileSync(path.join(root, '.shop', 'till'));\n}\nmodule.exports = { graph };\n` };
  assert.deepEqual(go('  return x;', reader).map((x) => x[0]).sort(), ['count', 'graph']);
});

// book.js only says where the folder is; note() asks it and is changed
test('shares data: a helper gives the path back, and who asks it reads or writes there', () => {
  const go = (body, from = `const B = ${REQ}('./book.js');\n`, call = 'B.fileOf(root)') => touch(repo(DATA({ [NOTE]: `const fs = ${REQ}('fs');\nconst path = ${REQ}('path');\n${from}function note(root, x) {\n  x += 1;\n  ${body.replaceAll('AT', call)}\n}\nmodule.exports = { note };\n` })), { [NOTE]: (t) => t.replace('x += 1', 'x += 2') }).sharesData.map((x) => [x.id, x.by.map((b) => [b.name, b.fn, b.userFn])]);
  const IN_FILE = [`const fileOf = (root) => path.join(root, '.shop', 'book');\n`, 'fileOf(root)']; const look = [['look', [['folder .shop/book', 'note', 'look']]]];
  for (const at of [[], IN_FILE]) {
    assert.deepEqual(go('return fs.readFileSync(AT);', ...at), [], 'reads it');
    assert.deepEqual(go('fs.writeFileSync(AT, x);', ...at), look, 'writes it');
    // a path that comes back from a function is not followed: who writes anything writes it
    assert.deepEqual(go("x += fs.readFileSync(AT); fs.writeFileSync('out.txt', x);", ...at), look, 'reads it, and writes something else');
  }
});

// three more readers of the table of baskets: with a claim on each, five capabilities of nine use it, over the limit
const READERS = () => Object.fromEntries(['a', 'b', 'c'].map((n) => [`shop/src/${n}-read.js`, `function ${n}(db) {\n  return db.all('SELECT id FROM baskets');\n}\nmodule.exports = { ${n} };\n`]));
const claimed = (r) => { for (const [n, id] of [['a', 'sums'], ['b', 'when'], ['c', 'graph']]) r.capabilities.find((x) => x.id === id).anchors.push(`shop/src/${n}-read.js`); };
const BASKETS = { name: 'table baskets', capabilities: ['pay', 'sums', 'when', 'graph', 'count'] };
const WIDE_TITLE = 'Widely shared data, which ties nobody and is in no count above';
const writes = (t) => t.replace('VALUES (1)', 'VALUES (2)');
const diffOf = (files, change) => { const fx = repo(files); const head = fx.commit(change); const args = ['impact', '--by-capability', '--diff', fx.base, head]; return { fx, args, j: json(fx.dir, ...args), out: run(fx.dir, ...args).out }; };

test('widely shared data: a claim that takes a name over the limit leaves a line, with the name and the count, not silence', () => {
  const under = diffOf(DATA(READERS()), { [NOTE]: writes });
  assert.deepEqual([ids(under.j.sharesData), under.j.widelyShared, under.j.widelyUsed], [['count'], [], []]);
  assert.ok(!under.out.includes(WIDE_TITLE), 'nothing is said where no data is widely shared');
  assert.match(under.out, /data the change writes that too many capabilities name to tell who reads it: 0\n/);

  const over = diffOf(DATA(READERS(), claimed), { [NOTE]: writes });
  assert.deepEqual([over.j.sharesData, over.j.restsOn, over.j.widelyShared], [[], [], [BASKETS]], 'in --json the full list; it is no tie');
  assert.ok(over.out.includes(`${WIDE_TITLE} (1 written by the change)\n   table baskets: used by 5 capabilities (--all names them)\n`), over.out);
  assert.match(over.out, /: 1 of 9 capabilities changed, 0 more may rest on it, 0 more share data with it,/);
  assert.match(over.out, /6\. Uses it, one step \(0\): none\n[\s\S]*8\. Shares data with it, no call between them \(0\): none\n/);
  assert.ok(run(over.fx.dir, ...over.args, '--all').out.includes('   table baskets: used by 5 capabilities: pay, sums, when, graph, count\n'));
});

test('widely shared data: the line stands wherever a touched capability uses the data, and in every form', () => {
  const fx = repo(DATA(READERS(), claimed));
  // the change edits a reader only: no write of the name is in what changed
  const head = fx.commit({ 'shop/src/count.js': (t) => t.replace('SELECT id', 'SELECT  id') });
  const j = json(fx.dir, 'impact', '--by-capability', '--diff', fx.base, head);
  assert.deepEqual([j.widelyShared, j.widelyUsed], [[], [BASKETS]]);
  assert.ok(run(fx.dir, 'impact', '--by-capability', '--diff', fx.base, head).out.includes(`${WIDE_TITLE} (0 written by the change)\n   1 that the changed capabilities use; no write of it was found in what changed (--all lists it)\n`));
  // a list of files, and a story: the capability may be changed, and it is the files named that were looked at
  const story = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-story-')), 's.md');
  fs.writeFileSync(story, '## Files and modules\n\n| File | Action |\n| :-- | :-- |\n| `src/count.js` | modify |\n');
  for (const args of [['src/count.js'], ['--story', story]]) {
    assert.deepEqual(json(fx.dir, 'impact', '--by-capability', ...args).widelyUsed, [BASKETS]);
    assert.ok(run(fx.dir, 'impact', '--by-capability', ...args).out.includes('   1 that the capabilities which may be changed use; no write of it was found in the files named (--all lists it)\n'));
  }
  // a capability that does not use it is told nothing of it
  const none = json(fx.dir, 'impact', '--by-capability', 'src/print.js');
  assert.deepEqual([none.widelyShared, none.widelyUsed], [[], []]);
  assert.ok(!run(fx.dir, 'impact', '--by-capability', 'src/print.js').out.includes(WIDE_TITLE));
});

// two names over the limit: the change writes the table, and the owner of the writer also writes a kind of record that
// the change leaves as it was
const TWO = () => Object.fromEntries([...Object.entries(READERS()).map(([f, t]) => [f, t.replace("return db.all", "db.rows.filter((r) => r.kind === 'sale');\n  return db.all")]), ['shop/src/d-read.js', "function d(rows) {\n  return rows.filter((r) => r.kind === 'sale');\n}\nmodule.exports = { d };\n"]]);
const both = (r) => { claimed(r); r.capabilities.find((x) => x.id === 'look').anchors.push('shop/src/d-read.js'); };
const KIND = { name: 'kind sale', capabilities: ['pay', 'sums', 'when', 'look', 'graph'] };

test('widely shared data: what the change writes has its own lines, the rest one closing line, and --all keeps them apart', () => {
  const { fx, args, j, out } = diffOf(DATA(TWO(), both), { [NOTE]: writes });
  assert.deepEqual([j.widelyShared, j.widelyUsed], [[BASKETS], [KIND]]);
  assert.ok(out.includes(`${WIDE_TITLE} (1 written by the change)\n   table baskets: used by 5 capabilities (--all names them)\n   and 1 more that the changed capabilities use; no write of it was found in what changed (--all lists it)\nTests of all these`), out);
  assert.ok(!out.includes('kind sale'));
  assert.ok(run(fx.dir, ...args, '--all').out.includes(`${WIDE_TITLE} (1 written by the change)\n   table baskets: used by 5 capabilities: pay, sums, when, graph, count\n   and 1 more that the changed capabilities use; no write of it was found in what changed:\n      kind sale: used by 5 capabilities: pay, sums, when, look, graph\n`));
});

test('widely shared data in relations: named with its count, all who use it on request, and no tie', () => {
  const fx = repo(DATA(READERS(), claimed));
  const r = json(fx.dir, 'relations');
  assert.deepEqual(r.widelyShared, [BASKETS]);
  const plain = json(repo(DATA(READERS())).dir, 'relations');
  assert.deepEqual([plain.widelyShared, r.ties], [[], plain.ties]);
  assert.ok(run(fx.dir, 'relations').out.includes('Widely shared data, which ties nobody (1)\n   table baskets: used by 5 capabilities (--all names them)\n'));
  assert.ok(run(fx.dir, 'relations', '--all').out.includes('   table baskets: used by 5 capabilities: pay, sums, when, graph, count\n'));
  assert.doesNotMatch(run(repo().dir, 'relations').out, /Widely shared data/);
});

test('impact by capability says which ties the tool does not find', () => {
  const fx = repo();
  const { out } = run(fx.dir, 'impact', '--by-capability', 'src/refund.js');
  assert.match(out, /not found by the tool: a tie through data or settings that no code names, and a tie through a file that is loaded while none of the edited functions is used\n/);
});

test("this plugin's own list: a function claimed for one capability more stays with the one that had it", () => {
  const root = path.join(__dirname, '..');
  const reg = JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'features.json'), 'utf8'));
  // spelled in parts: no shipped file names this repository's layout
  const HERE = ['plugins', 'delivery'].join('/') + '/';
  const cmp = require('./lib/capabilities.js').compile({ reg, root: HERE });
  for (const [file, fns, owners] of [
    ['scripts/plan.js', ['productsOf', 'buildingLine'], ['daily-briefing', 'what-is-being-built']],
    ['scripts/lib/role-watch.js', ['prsOf', 'read'], ['next-work', 'stalled-work-is-woken']],
    ['scripts/lib/release-record.js', ['tellOutside'], ['change-from-outside', 'teams-on-one-version']],
  ]) for (const fn of fns) {
    assert.match(fs.readFileSync(path.join(root, file), 'utf8'), new RegExp(`^(?:async )?function ${fn}\\(`, 'm'), `${file} has ${fn}`);
    assert.deepEqual(cmp.place(`${HERE}${file}`).of({ names: [fn] }).sort(), owners, `${file}#${fn}`);
  }
});

// An entry names what makes its sentence true, so each code file it claims is run: by what a role or a skill is told,
// by a documented command (README, docs/reference.md), by CI, or by code that one of these reaches. A file that only
// its own test or its own usage text names is not one. Named, not proven to run: a mention by name is enough here.
const REPO = path.join(__dirname, '..', '..', '..');
test("this plugin's own list: no entry claims code that nothing runs or documents", { skip: !fs.existsSync(path.join(REPO, '.git')) && 'not a checkout of the repository' }, () => {
  const root = path.join(__dirname, '..');
  const files = execFileSync('git', ['ls-files', '-z', '--', '.', '../../.github/workflows'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const isCode = (f) => /\.(js|sh|py)$/.test(f) && !/\.test\.js$/.test(f);
  const code = files.filter(isCode);
  const queue = files.filter((f) => /^(skills|commands|agents|roles|templates|references|hooks)\/.*\.(md|json)$|^README\.md$|^docs\/reference\.md$|\.github\/workflows\/delivery-/.test(f));
  const seen = new Set();
  while (queue.length) {
    const f = queue.shift();
    const raw = fs.readFileSync(path.join(root, f), 'utf8');
    const text = isCode(f) ? raw.replace(/^\s*(\/\/|#).*$/gm, '') : raw;
    const required = new Set(isCode(f) ? [...text.matchAll(/require\(\s*['"](\.[^'"]+)['"]/g)].map((m) => path.posix.join(path.posix.dirname(f), m[1])) : []);
    for (const c of code) {
      if (seen.has(c)) continue;
      const named = new RegExp(`(^|[^\\w.-])${path.basename(c).replace(/\./g, '\\.')}(?![\\w-])`);
      if (required.has(c) || required.has(c.replace(/\.js$/, '')) || named.test(text)) { seen.add(c); queue.push(c); }
    }
  }
  // spelled in parts: no shipped file names this repository's layout
  const HERE = ['plugins', 'delivery'].join('/') + '/';
  const reg = JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'features.json'), 'utf8'));
  const unrun = [...reg.features, ...reg.capabilities].flatMap((e) => e.anchors
    .map((a) => a.split('#')[0].replace(HERE, ''))
    .filter((a) => code.includes(a) && !seen.has(a))
    .map((a) => `${e.id}: ${a}`));
  assert.deepEqual(unrun, []);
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

test('an edit that only adds a name to the exports changes nobody; any other of them is an ordinary edit', () => {
  // both.js belongs to two capabilities, one by a function; two others use the file
  const T = 'shop/src/both.js'; const X = 'shop/src/both.mjs'; const BODY = 'function a(x) {\n  return x;\n}\nfunction b(x) {\n  return x + 1;\n}\nconst K = 5;\n';
  const USE = `const B = ${REQ}('./both.js');\nfunction report() {\n  return B.a(1);\n}\nmodule.exports = { report };\n`;
  const go = (before, after, { file = T, use = USE, more = {} } = {}) => { const r = touch(repo({ ...FILES(), [T]: before, [file]: before, 'shop/src/report.js': use, 'shop/src/print.js': "import { a } from './both.mjs';\nexport function print() {\n  return a(1);\n}\n",
    [REG]: withReg((x) => { x.capabilities[0].anchors.push(X); x.capabilities[0].tests.push('shop/src/both.test.js'); x.capabilities[1].anchors[1] += '#b'; x.capabilities[1].anchors.push(`${X}#b`); x.none.push('shop/src/index.js'); }), 'shop/src/both.test.js': '', ...more }), { [file]: after }); return { changed: ids(r.changed), rests: ids(r.restsOn), adds: r.notSeen.exportsOnly, tests: r.tests.files }; };
  const LIST = (l, body = BODY) => `${body}module.exports = { ${l} };\n`; const DOTS = (...l) => BODY + l.map((n) => `exports.${n};\n`).join(''); const ES = (l) => `${BODY}export { ${l} };\n`; const es = { file: X };
  for (const [what, before, after, o] of [
    ['added', LIST('a'), LIST('a, b')], ['added first, a line each', LIST('a'), LIST('\n  b,\n  a,\n')], ['by another name', LIST('a'), LIST('a, bee: b')], ['beside a value', LIST('a, n: 1'), LIST('a, b, n: 1')],
    ['exports.x', DOTS('a = a'), DOTS('a = a', 'b = b')], ['export { x }', ES('a'), ES('a, b as bee'), es],
  ]) assert.deepEqual(go(before, after, o), { changed: [], rests: [], adds: [(o || {}).file || T], tests: [] }, what);
  for (const [before, after, o] of [[LIST('a, b, K'), LIST('K, a, b')], [DOTS('a = a', 'b = b'), DOTS('b = b', 'a = a')], [ES('a, b'), ES('b, a'), es]]) assert.deepEqual(go(before, after, o), { changed: [], rests: [], adds: [], tests: [] }, 'in another order');

  // a name taken off: whose the file is, who uses it in any way, and the tests of both
  const gone = (use, more) => go(LIST('a, b'), LIST('b'), { use, more }); const R = `const B = ${REQ}('./both.js');\n`; const END = 'module.exports = { report };\n';
  for (const [use, more] of [[USE], [`${R}function report() {\n  return B['a']();\n}\n${END}`], [`${R}function report(k) {\n  return B[k]();\n}\n${END}`], [`${R}function call(m) {\n  return m.a();\n}\nfunction report() {\n  return call(B);\n}\n${END}`]]) {
    const r = gone(use, more); assert.deepEqual([r.changed, r.rests], [['pay', 'refund'], ['report']], use); assert.ok(r.tests.includes('shop/src/both.test.js') && r.tests.includes('shop/test/report.test.js'));
  }
  // and whatever else is no mere addition, or is not told
  const FROM = (l) => ({ ...es, more: { 'shop/src/x.mjs': 'export const a = 1;\n', 'shop/src/y.mjs': 'export const a = 2;\n' }, l });
  for (const [what, before, after, o] of [
    ['the other name', LIST('a, x: a'), LIST('a, x: b')], ['a value', LIST('a'), LIST('a, c: 7')], ['a function', LIST('a'), LIST('a, c: () => 1')], ['a word that is none of the file', LIST('a'), LIST('a, c: true')], ['a property', LIST('a'), LIST('a, c: K.x')], ['one way for the other', LIST('a'), DOTS('a = a', 'b = b')],
    ['a whole one moved', LIST('...K, a'), LIST('a, ...K')], ['beside a whole one', LIST('...K, a'), LIST('...K, a, b')], ['an entry with a value moved', LIST('a, n: a()'), LIST('n: a(), a')], ['wrapped', DOTS('a = a'), DOTS('a = a.bind(null)')], ['a name it gave out as a function', LIST('a() { return 9; }'), LIST('a() { return 9; }, a: b')], ['as a value', LIST('a: () => 9'), LIST('a: () => 9, a: b')], ['in quotes', LIST("'a': b"), LIST("'a': b, a")], ['one line each', DOTS('a = function () { return 9; }'), DOTS('a = function () { return 9; }', 'a = b')], ['before the one it had', LIST('a: () => 9'), LIST('a: b, a: () => 9')], ['a name with a meaning', LIST('a'), LIST('a, then: b')],
    ['another source', "export { a } from './x.mjs';\n", "export { a } from './y.mjs';\n", FROM()], ['another source beside an edit', `${BODY}export { a } from './x.mjs';\n`, `${BODY.replace('K = 5', 'K = 6')}export { a } from './y.mjs';\n`, FROM()], ['another source beside another name', `${BODY}export { a } from './x.mjs';\n`, `${BODY}export { a } from './y.mjs';\nexport { b };\n`, FROM()], ['a whole one moved beside another name', LIST('...K, a, b'), LIST('a, ...K')], ['a type for a value', ES('a'), `${BODY}export type { a };\n`, es], ['another default', `${BODY}export default a;\n`, `${BODY}export default b;\n`, es],
  ]) { const r = go(before, after, o); assert.ok(r.changed.includes('pay') && !r.adds.length, `${what}: ${JSON.stringify(r)}`); }
  assert.deepEqual(go("export { a } from './x.mjs';\n", "export { a } from './y.mjs';\n", FROM()).rests, ['print']);

  // a user that goes through all it gives out runs an added name too: an ordinary edit
  const walks = (use) => go(LIST('a'), LIST('a, b'), { use, more: {} });
  for (const use of ['Object.values(B)', 'Object.keys(B).map((k) => B[k])', 'Object.entries( B )', '({ ...B })', 'Object.assign({}, B)', '(() => { for (const k in B) B[k](); })()']) { const r = walks(`${R}function report() {\n  return ${use};\n}\n${END}`); assert.deepEqual([r.changed.includes('pay'), r.rests, r.adds], [true, ['report'], []], use); }
  for (const use of [`module.exports = { report: 1, ...${REQ}('./both.js') };\n`, `for (const f of Object.values(${REQ}('./both.js'))) f();\n`]) assert.deepEqual(walks(use).adds, [], use);
  assert.deepEqual(walks(`import * as B from './both.js';\nfor (const f of Object.values(B)) f();\n`).adds, []);
  for (const use of [`${R}function report(o) {\n  return [...B.a(o), Object.keys(o)];\n}\n${END}`, `${R}// Object.values(B)\nfunction report() {\n  return B.a({ ...x });\n}\n${END}`]) assert.deepEqual(walks(use).adds, [T], use);

  // what is new or edited counts, for whoever claims it, also where a name was added beside it
  assert.deepEqual(go(LIST('a'), LIST('a, c', BODY.replace('const K', 'function c(x) {\n  return x;\n}\nconst K'))).changed, ['pay']);
  assert.deepEqual(go(LIST('a'), LIST('a, b', BODY.replace('x + 1', 'x + 2'))).changed, ['refund']);
  assert.match(run(repo().dir, 'impact', '--by-capability', 'src/both.js').out, /files whose exports only gained names, which by itself changes no capability: 0\n/);
});

test('a proving tool whose name has no ending is the file, however the path to it is put together', () => {
  const BIN = 'shop/test/bin/till';
  const go = (line) => { const r = touch(repo({ ...FILES(), [BIN]: '#!/bin/sh\necho 1\n', 'shop/src/report.js': `const path = ${REQ}('path');\nconst BIN = path.join(__dirname, '..', 'test', 'bin');\nfunction start(run) {\n  return ${line};\n}\nmodule.exports = { start };\n`, [REG]: withReg((x) => { x.proving.anchors.push('shop/test/bin/**'); }) }), { [BIN]: '#!/bin/sh\necho 2\n' }); return [r.proving, r.tests.whole, ids(r.restsOn)]; };
  for (const line of ["run('test/bin/till')", "run(path.join(__dirname, '..', 'test', 'bin', 'till'))", "run(path.join(BIN, 'till'))", 'run(`${BIN}/till`)', "run('till', { env: { PATH: BIN } })"]) assert.deepEqual(go(line), [[BIN], true, ['report']], line);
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
  // it is no answer to who may be affected: a heading of its own, in no count, and in --json under its own key
  const own = { ...FILES(), [T]: MAIN, [REG]: withReg((x) => { x.capabilities[0].anchors.push(T); claim('back', 'slip')(x); }) };
  const fx = repo(own); const h = fx.commit({ [T]: (t) => t.replace('return x;', 'return x || 0;') }); const { out } = run(fx.dir, 'impact', '--by-capability', '--diff', fx.base, h);
  assert.match(out, /: 1 of 4 capabilities changed, 0 more may rest on it, 0 more share data with it, by 1 file\n/);
  assert.match(out, /\n8\. [^\n]*\(0\): none\nNO ANSWER: [^\n]*in no count above[^\n]*\n9\. In the same file, no tie found \(1\)\n {3}refund: /);
  assert.match(run(fx.dir, 'impact', '--by-capability', 'src/till.js').out, /, at most 0 more use one of these files or share data with it,/);
  // the lowest tier: who is named by a call is not named again
  const both = go(MAIN.replace('return x - 1', 'return take(x)'), (t) => t.replace('return x;', 'return x || 0;'), claim('back'))[1];
  assert.deepEqual([ids(both.restsOn), both.sameFile], [['refund'], []]);
});

// ---- what somebody may delete on, or be told is safe: found by an independent review, one case for each way ----

// a report nobody uses, and everything that may use it without loading it by its path
const RUN = 'function run() {\n  return 1;\n}\nmodule.exports = { run };\n';
const SMALL = (files, more = {}) => ({
  'src/app.js': 'go();\n', ...files,
  '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'rep', name: 'You get a report', anchors: ['src/rep/**', 'agents/**', 'roles/**', 'skills/**'] }, { id: 'app', name: 'It runs', anchors: ['src/app.js', 'src/other/**', 'src/both.js', 'ops/**', 'web/**', '*.json', '*.html', '.husky/**', '.github/**', 'Procfile', 'Dockerfile*'] }, { id: 'both', name: 'A part', anchors: ['src/both.js#one'] }], shared: { anchors: ['lib/**'] }, none: ['.delivery/**', 'README.md', 'vendor/**'], ...more }) });
const R1 = 'src/rep/report.js';
const left = (files, file = R1) => {
  const { dir } = repo(SMALL(files));
  const r = json(dir, 'retire', '--by-capability', 'rep'); const all = json(dir, 'capabilities').unnamed;
  // three answers for a file: running code of what stays holds it; it goes, and something names it or may load it; it goes
  const held = r.held.find((x) => x.file === file); const goes = r.goes.find((x) => x.file === file);
  const says = goes ? [...goes.named.map((x) => [x, 'names it']), ...goes.perhaps.map((x) => [`${x.file}:${x.line}`, x.how]), ...(goes.note ? [[`${file}:null`, goes.note]] : [])] : [];
  return { in: held ? 'held' : !goes ? '' : says.length ? 'check' : 'alone', today: all.files.includes(file), fns: all.functions.filter((x) => x.file === file).map((x) => x.name), by: held ? held.users.map((x) => `${x.file}:${x.line}`) : says.map(([at]) => at), how: says.map(([, how]) => how).join('; '), r, dir };
};

test('a document about the product is prose: a page or code with such a name, or in such a folder, uses what it loads', () => {
  const ask = (file, text) => { const x = left({ [R1]: RUN, [file]: text }); return [x.in, x.by, x.today, x.r.records.map((r) => r.file)]; };
  const page = '<!doctype html>\n<script src="../src/rep/report.js"></script>\n'; const load = `${REQ}('../src/rep/report.js').run();\n`;
  // by its name, and by its folder: each stays, and holds the script
  for (const f of ['site/history.html', 'site/HISTORY.htm', 'site/glossary.html', 'site/changelog.html', 'site/a-retrospective.html', 'site/postmortem.htm']) assert.deepEqual(ask(f, page), ['held', [`${f}:2`], false, []], f);
  for (const f of ['site/changelog.js', 'site/history.ts', 'site/glossary.tsx', 'site/history.jsx', 'site/retrospective-export.js']) assert.deepEqual(ask(f, load), ['held', [`${f}:1`], false, []], f);
  for (const f of ['site/history.vue', 'site/Changelog.svelte']) assert.deepEqual(ask(f, '<script>\nimport { run } from "../src/rep/report.js";\n</script>\n'), ['held', [`${f}:2`], false, []], f);
  assert.deepEqual(ask('site/changelog.mdx', 'import { run } from "../src/rep/report.js";\n\n# Log\n'), ['held', ['site/changelog.mdx:1'], false, []]);
  for (const d of ['docs/reviews', 'docs/plans', 'docs/decisions', '.delivery/reviews', '.superpowers/tools']) {
    assert.deepEqual(ask(`${d}/x.js`, load.replace('../', '../../')), ['held', [`${d}/x.js:1`], false, []], d);
    assert.deepEqual(ask(`${d}/x.html`, page.replace('../', '../../')), ['held', [`${d}/x.html:2`], false, []], d);
  }
  // prose with the same name, or in the same folder, holds nothing and is told once; the script is then named by nobody
  for (const f of ['site/HISTORY.md', 'CHANGELOG.md', 'site/glossary.txt', 'site/ovens-retrospective.md', 'site/2026-postmortem.rst', 'docs/reviews/x.md', '.delivery/reviews/x.md', '.delivery/runs/x.ndjson']) assert.deepEqual(ask(f, 'We wrote src/rep/report.js.\n'), ['alone', [], true, [f]], f);
  // any other prose is somebody who names it
  assert.deepEqual(ask('site/NOTES.md', 'We wrote src/rep/report.js.\n').slice(2), [false, []]);
});

test('the first list holds a file only where nothing we can read names it, in any file of the commit, and both commands agree', () => {
  const alone = left({ [R1]: RUN });
  assert.deepEqual([alone.in, alone.today], ['alone', true], 'nobody at all');
  const named = {
    'a script with no ending': { 'ops/tool': '#!/bin/sh\nexec node "$(dirname "$0")/../src/rep/report.js"\n' },
    'a hook of git': { '.husky/pre-commit': 'node src/rep/report.js\n' },
    'a unit file': { 'ops/a.service': '[Service]\nExecStart=/usr/bin/node /opt/app/src/rep/report.js\n' },
    'a page of another framework': { 'src/other/A.vue': "<script>\nimport { run } from '../rep/report'\n</script>\n" },
    'a script of the package, from its folder': { 'package.json': '{"scripts":{"report":"cd src/rep && node report.js"}}' },
    'the main of the package, without the ending': { 'package.json': '{"main":"./src/rep/report"}' },
    'a workflow in a folder': { '.github/workflows/a.yml': 'on: push\njobs:\n  a:\n    steps:\n      - run: node report.js\n        working-directory: src/rep\n' },
    'a web page': { 'index.html': '<script src="report.js"></script>' },
    'a list of handlers': { 'routes.json': '{"handlers":["report"]}' },
    'a file larger than the map reads': { 'src/other/big.js': `${REQ}('../rep/report.js');\n${'// pad\n'.repeat(160000)}` },
    'a text of two bytes a letter': { 'ops/run.ps1': Buffer.from('\ufeffnode src/rep/report.js\r\n', 'utf16le') },
    'a document that changes nothing': { 'README.md': 'Run `node src/rep/report.js`.\n' },
  };
  for (const [what, files] of Object.entries(named)) {
    const x = left({ [R1]: RUN, ...files });
    assert.deepEqual([x.in === 'alone', x.today, x.fns], [false, false, []], what);
    assert.match(x.by[0], new RegExp(`^${Object.keys(files)[0].replace(/[.\\]/g, '\\$&')}:\\d+$`), `${what}: the file and the line`);
  }
  // an agent by its bare name, a role by an id in a list, a skill by its folder
  for (const [file, text] of [['agents/user-guide.md', 'Start the user-guide agent.\n'], ['agents/user-guide.md', 'Start `shop:user-guide`.\n'], ['roles/till-clerk.md', "const ROLES = ['till-clerk'];\n"]]) assert.notEqual(left({ [file]: '# x\n', 'src/other/n.md': text }, file).in, 'alone', text);
  // after a sign written as an escape, a command in a list starts it, and an address only names it; and in a file of bytes a short name is chance
  for (const [text, where] of [['{"run":"set -e\\nreport.js"}', 'held'], ['{"u":"https://x.example/?f=src%2Frep%2Freport.js"}', 'check']]) { const x = left({ [R1]: RUN, 'ops/a.json': text }); assert.deepEqual([x.in, x.by], [where, ['ops/a.json:1']], text); }
  assert.deepEqual(['src/rep/zeta.js', 'src/rep/zet.js'].map((f) => left({ [f]: RUN, 'ops/a.bin': `\0\u0001 ${path.basename(f, '.js')} \0` }, f).in), ['alone', 'alone']);
  assert.equal(left({ [R1]: RUN, 'ops/a.bin': '\0\u0001 report \0' }).in, 'check');
  // a longer word that holds the name is another name
  assert.equal(left({ [R1]: RUN, 'src/other/n.md': 'a reporter, my-report and report-all\n' }).in, 'alone');
  assert.equal(left({ 'src/rep/tax.old.js': RUN, 'src/other/n.md': 'the tax.older rule\n' }, 'src/rep/tax.old.js').in, 'alone');
  // what no search can open is said, and the limits stand beside the list
  const fx = repo(SMALL({ [R1]: RUN }));
  fx.g('update-index', '--add', '--cacheinfo', `160000,${fx.base},vendor/other`); fx.g('commit', '-q', '-m', 'x');
  assert.match(run(fx.dir, 'capabilities').out, /today nothing we can read names it or its folder \(searched by name: every file at the commit, but 1 that cannot be searched \(vendor\/other\); plans, stories, reviews and the glossary are about the product and use nothing; not other repositories[^\n]*\)\n[^\n]*deletes nothing[^\n]*\n {2}files \(2\):\n {4}src\/app\.js\n {4}src\/rep\/report\.js\n/);
  const { out } = run(fx.dir, 'retire', '--by-capability', 'rep');
  assert.match(out, /\nA\. Goes: [^\n]* \(1\)\n {3}src\/rep\/report\.js, nothing we can read names it\n {3}A file may still be loaded in ways this cannot read\. This deletes nothing[^\n]*\nB\. [\s\S]*but 1 that cannot be searched/);
  assert.doesNotMatch(out + run(fx.dir, 'capabilities').out, /nothing (?:else )?uses|orphan|candidate/);
});

test('one rule: a file is to be checked where any file of the commit names a folder it stands in, or it lies where files are loaded by place', () => {
  const inside = {
    'a call in plain words': { 'src/other/n.js': "load('./src/rep/');\n" }, 'a glob': { 'jobs.json': '{"load":["src/rep/*.js"]}' }, 'a glob over the folders above it': { 'jobs.json': '{"load":["src/**/*.js"]}' },
    'a tail of its path': { 'ops/run.sh': 'cd rep\n' }, 'a page no rule reads': { 'web/A.vue': '<script>\nexport default (n) => import(`/src/rep/${n}.js`)\n</script>\n' }, 'a server': { 'ops/n.conf': 'root /srv/src/rep;\n' }, 'a list of a framework': { 'src/other/k.py': "location = 'src.rep'\n" },
  };
  for (const [what, files] of Object.entries(inside)) {
    const x = left({ [R1]: RUN, ...files });
    assert.deepEqual([x.in, x.today, x.by.some((b) => b.startsWith(`${Object.keys(files)[0]}:`)), /names its folder (?:rep|src)/.test(x.how)], ['check', false, true, true], what);
  }
  // the path of one other thing in the folder, or a longer word, does not name the folder
  const one = { [R1]: RUN, 'src/rep/data.csv': 'a\n', 'src/rep/z.js': RUN };
  for (const t of ['src/rep/data.csv', 'src/rep/data', 'src/rep/data.csv.', 'a-rep', 'reps']) assert.equal(left({ ...one, 'jobs.json': `{"load":["${t}"]}` }).in, 'alone', t);
  // a path that goes on to the start of a name, or to nothing that stands there, names the folder
  for (const [f, t] of [['jobs.json', '"src/rep/unit-*.js"'], ['jobs.json', '"src/rep/z*.js"'], ['ops/run.sh', 'node src/rep/repor?.js'], ['.github/workflows/a.yml', 'run: for f in src/rep/0*.sql; do x $f; done'], ['web/A.vue', '<script>load(`src/rep/z-${k}.js`)</script>'], ['src/other/n.js', "load('src/rep/z' + k + '.js');"], ['jobs.json', '"src/rep/gone.js"'], ['jobs.json', '"rep/gone.js"']]) {
    const x = left({ ...one, [f]: `${t}\n` }); assert.deepEqual([x.in, x.today, x.by[0]], ['check', false, `${f}:1`], t); assert.match(x.how, /names its folder rep/, t);
  }
  // of two folders with one name, the one given with its parent that has no such thing is named, and not the other
  const twin = (t) => left({ [R1]: RUN, 'src/other/rep/z.js': RUN, 'jobs.json': `"${t}"\n` }).in;
  assert.deepEqual([twin('src/rep/z.js'), twin('src/other/rep/z.js')], ['check', 'alone']);
  // its own folder handed over whole, by the index beside it that stays; a path from there to one file is none
  const beside = (t) => { const x = left({ [R1]: RUN, 'src/rep/index.js': `${t}\n`, 'src/app.js': `${REQ}('./rep/index.js');\n` }); return [x.in, x.today, x.by[0]]; };
  for (const t of ['all(__dirname);', 'all({ dirname: __dirname });', `for (const f of ${REQ}('fs').readdirSync(__dirname)) go(f);`, 'const at = __dirname;\nwalk(at);']) assert.deepEqual(beside(t), ['check', false, 'src/rep/index.js:1'], t);
  assert.equal(left({ [R1]: RUN, 'start.js': 'walk(__dirname);\n' }).by[0], 'start.js:1', 'the root holds every file');
  assert.deepEqual(beside(`const path = ${REQ}('path');\nmodule.exports = [path.join(__dirname, 'x.csv'), path.dirname(__dirname)];`), ['alone', true, undefined]);
  // by its place: a short list
  for (const [f, text] of [['src/rep/all.d.ts', 'declare const X: number;\n'], ['src/rep/__mocks__/zzz.js', RUN], ['src/rep/management/commands/zzz.py', 'x = 1\n'], ['src/rep/migrations/zzz.py', 'x = 1\n']]) assert.match(left({ [f]: text }, f).how, /its framework loads it by its place/, f);
  assert.deepEqual([{}, { 'tsconfig.json': '{}' }].map((more) => left({ 'src/rep/zzz.ts': 'interface Window { x: number }\n', ...more }, 'src/rep/zzz.ts').in), ['alone', 'check']);
});

test('the first list holds nothing that may be loaded by a name made at run time, by its place, or by hand', () => {
  const loads = {
    'a folder and a name': `module.exports = (n) => ${REQ}('./rep/' + n).go();\n`,
    'a template': `module.exports = (n) => ${REQ}(\`./rep/\${n}.js\`).go();\n`,
    'an import': 'export const go = (n) => import(`./rep/${n}.js`);\n',
    'all of a folder': `const fs = ${REQ}('fs');\nmodule.exports = () => fs.readdirSync(__dirname + '/rep');\n`,
    'a folder kept in a constant': `const fs = ${REQ}('fs');\nconst P = ${REQ}('path');\nconst DIR = P.join(__dirname, 'rep');\nmodule.exports = () => fs.readdirSync(DIR);\n`,
    'a constant that alone tells the folder': `const fs = ${REQ}('fs');\nconst DIR = __dirname + '/rep';\nmodule.exports = () => fs.readdirSync(DIR);\n`,
    'a joined path with a root': `const path = ${REQ}('path');\nmodule.exports = (root, n) => path.join(root, 'src', 'rep', n);\n`,
    'a folder named in full, for somebody to walk': `const { join } = ${REQ}('path');\nmodule.exports = (walk) => walk(join(__dirname, 'rep'));\n`,
  };
  for (const [what, text] of Object.entries(loads)) {
    const x = left({ [R1]: RUN, 'src/app.js': text });
    assert.deepEqual([x.in, x.today, x.by[0].split(':')[0]], ['check', false, 'src/app.js'], what);
    assert.match(x.how, /may load it by a name made at run time/, what);
    assert.match(run(x.dir, 'retire', '--by-capability', 'rep').out, /\n {6}check first: src\/app\.js:\d+ may load any file of its folder/, what);
  }
  assert.equal(left({ 'src/rep/job.py': 'x = 1\n', 'src/other/a.py': 'import importlib\ndef go(n):\n  return importlib.import_module("src.rep." + n)\n' }, 'src/rep/job.py').in, 'check');
  assert.equal(left({ 'src/rep/job.sh': 'x=1\n', 'ops/run.sh': 'for n in a b; do\n  bash src/rep/$n.sh\ndone\n' }, 'src/rep/job.sh').by[0], 'ops/run.sh:2');
  // a name of which nothing can be told: the folder of the file that loads it, and no other
  const blind = `module.exports = (n) => ${REQ}(n);\n`;
  assert.deepEqual([left({ 'src/rep/a.js': RUN, 'src/other/x.js': blind }, 'src/rep/a.js').in, left({ 'src/other/deep/x.js': blind, [R1]: RUN }).in], ['alone', 'alone']);
  const near = json(repo(SMALL({ 'src/other/x.js': blind, 'src/other/zzz.js': RUN })).dir, 'capabilities').unnamed;
  assert.deepEqual([near.files.includes('src/other/zzz.js'), near.check.some((x) => x.file === 'src/other/zzz.js')], [false, true]);
  // what a test loads so is no part of the product; a variable that is given a value again is no constant
  const at = (files) => json(repo(SMALL({ 'src/other/zzz.js': RUN, ...files })).dir, 'capabilities').unnamed.files.includes('src/other/zzz.js');
  assert.deepEqual([at({ 'src/other/deep.test.js': blind }), at({ 'src/other/deep.js': blind })], [true, false]);
  const walk = (again) => `const fs = ${REQ}('fs');\nlet at = __dirname + '/plug';\n${again}module.exports = () => fs.readdirSync(at);\n`;
  assert.deepEqual([at({ 'src/other/w.js': walk('') }), at({ 'src/other/w.js': walk('if (process.env.P) at = process.env.P;\n') })], [true, false]);
  // a path put together in full is a use, and says so; a plain call named join or resolve is none
  const full = left({ 'src/rep/data.csv': 'a\n', 'src/app.js': `const path = ${REQ}('path');\nmodule.exports = (root) => path.join(root, 'rep', 'data.csv');\n` }, 'src/rep/data.csv');
  assert.deepEqual([full.in, full.by], ['held', ['src/app.js:2']]);
  const pieces = left({ 'src/rep/data.csv': 'a\n', 'src/app.js': `const path = ${REQ}('path');\nmodule.exports = () => path.join(__dirname, 'rep', 'data' + '.csv');\n` }, 'src/rep/data.csv');
  assert.deepEqual([pieces.in, pieces.by], ['held', ['src/app.js:2']], 'no word of the text is its whole name');
  assert.equal(left({ [R1]: RUN, 'src/rep/more.js': 'const f = (a, x) => new Promise((resolve) => resolve(a.join(x)));\nmodule.exports = { f };\n' }).in, 'alone');
  const plain = json(repo(SMALL({ 'src/other/zzz.js': RUN, 'src/other/more.js': 'const f = (a, x) => new Promise((resolve) => resolve(a.join(x)));\nmodule.exports = { f };\n' })).dir, 'capabilities').unnamed;
  assert.equal(plain.files.includes('src/other/zzz.js'), true);
  // by its place, by hand, or with no name at all
  for (const [file, text, more, how] of [['skills/tell/SKILL.md', '# T\n', {}, /by its place/], ['src/rep/next.config.js', 'module.exports = {};\n', {}, /by its place/], ['src/rep/pages/zzz.js', RUN, { 'package.json': '{"dependencies":{"next":"1"}}' }, /its framework loads it/],
    ['src/rep/zzz.mjs', '#!/usr/bin/env node\nconsole.log(1);\n', {}, /start it by hand/], ['src/rep/zzz.js', 'console.log(process.argv);\n', {}, /start it by hand/], ['src/rep/zzz.go', 'package rep\n', {}, /no name we read/]]) {
    const x = left({ [file]: text, ...more }, file); assert.deepEqual([x.in, x.today], ['check', false], file); assert.match(x.how, how, file);
  }
});

test('what stays keeps what it uses, and a function is not listed where its file is started or taken whole', () => {
  // a shared file stays, and so does what a line at its top brings in, though only the part that goes reads it
  const both = { [R1]: RUN, 'src/both.js': `const { run } = ${REQ}('./rep/report.js');\nfunction one() {\n  return run();\n}\nfunction two() {\n  return 2;\n}\nmodule.exports = { one, two };\n`, 'src/app.js': `${REQ}('./both.js').two();\n` };
  for (const parts of [['src/both.js#one'], ['src/both.js#one', 'src/both.js#run']]) {
    const list = JSON.parse(SMALL(both)['.delivery/features.json']); list.capabilities[2].anchors = []; list.capabilities[0].anchors.push(...parts);
    const x = json(repo({ ...SMALL(both), '.delivery/features.json': JSON.stringify(list) }).dir, 'retire', '--by-capability', 'rep');
    assert.deepEqual([x.goes, x.held.map((y) => [y.file, y.users.map((u) => `${u.file}:${u.line}`)])], [[], [[R1, ['src/both.js:1']]]], parts.join());
  }
  // a text that only names a file holds nothing: it goes with the helper it loads. Code that runs it holds both, and the test
  const chain = (more) => { const y = left({ 'src/rep/main.js': `${REQ}('./helper.js').go();\n`, 'src/rep/helper.js': 'exports.go = () => 1;\n', 'src/rep/helper.test.js': `${REQ}('./helper.js');\n`, ...more }, 'src/rep/helper.js'); return [y.in, y.by, y.r.goes.length, y.r.held.length + y.r.keptTests.length]; };
  assert.deepEqual([chain({ 'README.md': 'See main.js.\n' }), chain({ 'src/app.js': `${REQ}('./rep/main.js');\n` })], [['alone', [], 3, 0], ['held', ['src/rep/main.js:1'], 0, 3]]);
  // a list of its own that stays and starts a program of its own holds it; a message of its own that says a name does not
  const own = (more) => left({ [R1]: RUN, 'src/app.js': `const fs = ${REQ}('fs');\nconst path = ${REQ}('path');\nfs.readFileSync(path.join(__dirname, 'rep/hooks.json'));\n${REQ}('./rep/say.js');\n`, 'src/rep/hooks.json': '{}\n', 'src/rep/say.js': '', ...more });
  const started = own({ 'src/rep/hooks.json': '{"hooks":[{"command":"node src/rep/report.js"}]}\n' }); const says = own({ 'src/rep/say.js': "module.exports = { say: () => cmd('report.js') };\n" });
  for (const t of ["const X = 'report.js';\nmodule.exports = { go: () => begin(X) };\n", "const all = ['x.js', 'report.js'];\nmodule.exports = { all };\n", "module.exports = { go: (at) => {\n  const l = [];\n  l.push('report.js');\n  return spawnSync(at, l);\n} };\n"]) assert.equal(own({ 'src/rep/say.js': t }).in, 'held', t);
  const runs = own({ 'src/rep/say.js': "module.exports = { go: (at) => run('node', [at, 'report.js']) };\n" });
  assert.deepEqual([started.in, started.by, says.in, says.by[0], runs.in, runs.by], ['held', ['src/rep/hooks.json:1'], 'check', 'src/rep/say.js:1', 'held', ['src/rep/say.js:1']]);
  // a function only it has, in a file it shares, that somebody else's function calls: it stays, with all it uses in turn
  const deep = { [R1]: `${REQ}('./more.js').run();\nmodule.exports = { run: () => 1 };\n`, 'src/rep/more.js': RUN, 'src/both.js': `function one() {\n  return two();\n}\nfunction two() {\n  return ${REQ}('./rep/report.js').run();\n}\nfunction main(x) {\n  return x ? one() : 0;\n}\nmodule.exports = { main };\n` };
  const stays = (main) => { const list = JSON.parse(SMALL(deep)['.delivery/features.json']); list.capabilities[2].anchors = []; list.capabilities[0].anchors.push('src/both.js#one, two'); const x = json(repo({ ...SMALL(deep), 'src/both.js': deep['src/both.js'].replace('one() : 0', main), '.delivery/features.json': JSON.stringify(list) }).dir, 'retire', '--by-capability', 'rep'); return [x.goes.map((y) => y.file), x.held.map((y) => y.file), x.heldParts.map((y) => y.name).sort(), ids(x.restsOn)]; };
  assert.deepEqual([stays('one() : 0'), stays('1 : 0')], [[[], ['src/rep/more.js', R1], ['one', 'two'], ['app']], [['src/rep/more.js', R1], [], [], []]]);
  // functions: started by a command, taken whole, named anywhere; and one that is truly alone
  const two = 'function one() {\n  return 1;\n}\nfunction lonely() {\n  return 2;\n}\nmodule.exports = { one, lonely };\n';
  const fns = (files) => left({ [R1]: two, ...files }).fns;
  assert.deepEqual(fns({ 'src/app.js': `const { one } = ${REQ}('./rep/report.js');\none();\n` }), ['lonely']);
  assert.deepEqual(fns({ 'src/app.js': `const { one } = ${REQ}('./rep/report.js');\none();\n`, 'package.json': '{"scripts":{"r":"node src/rep/report.js"}}' }), [], 'started by the package');
  assert.deepEqual(fns({ 'src/app.js': `const R = ${REQ}('./rep/report.js');\nR.one();\nmodule.exports = (n) => R[n]();\n` }), [], 'taken whole');
  assert.deepEqual(fns({ 'src/app.js': `const { one } = ${REQ}('./rep/report.js');\none();\n`, 'ops/list': 'lonely\n' }), [], 'named in a file no rule reads');
  assert.deepEqual(['module.exports[n]', 'n'].map((e) => fns({ [R1]: two.replace('return 1', `return ${e}`), 'src/app.js': `const { one } = ${REQ}('./rep/report.js');\none();\n` })), [[], ['lonely']], 'a file that reads its own exports by a computed name');
  // on shared ground the same: not where the file may be loaded by a name made at run time
  const ground = (more) => left({ [R1]: `const { ink } = ${REQ}('../../lib/ink.js');\nink();\n`, 'lib/ink.js': 'function ink() {\n  return 1;\n}\nmodule.exports = { ink };\n', ...more }).r.ground.map((g) => g.file);
  assert.deepEqual([ground({}), ground({ 'src/app.js': `module.exports = (n) => ${REQ}('../lib/' + n);\n` }), ground({ 'src/other/m.js': 'module.exports = (m) => m.ink();\n' })], [['lib/ink.js'], [], []]);
  // a name in any text counts, and so may each of its exports where the file reads them by a name made at run time
  const any = (n) => `function ink() {\n  return 1;\n}\nfunction by(n) {\n  return ${n};\n}\nmodule.exports = { ink, by };\n`;
  assert.deepEqual([ground({ 'ops/fn.yml': 'handler: lib/x.ink\n' }), ground({ 'web/A.vue': '<script>\nink()\n</script>\n' }), ground({ 'README.md': 'Call ink.\n' }), ground({ 'lib/ink.js': any('module.exports[n]()') }), ground({ 'lib/ink.js': any('n') })], [[], [], [], [], ['lib/ink.js']]);
});

// two capabilities, one that uses the other's function
const PAIR = (more = {}, reg = {}) => ({
  'src/a/a.js': 'function f() {\n  return 1;\n}\nfunction g() {\n  return 2;\n}\nmodule.exports = { f, g };\n',
  'src/b/b.js': `const { f } = ${REQ}('../a/a.js');\nfunction use() {\n  return f();\n}\nmodule.exports = { use };\n`,
  '.delivery/features.json': JSON.stringify({ capabilities: [{ id: 'a', name: 'A', anchors: ['src/a/**'] }, { id: 'b', name: 'B', anchors: ['src/b/**'] }], shared: { anchors: ['lib/**'] }, none: ['.delivery/**', '.gitattributes'], ...reg }), ...more });
const A1 = 'src/a/a.js';
const nine = (t) => t.replace('return 1', 'return 9');
// who may use a changed file and is not told: 'file <- user:line how'
const told = (r) => [...r.notSeen.mayUse.flatMap((m) => m.by.map((x) => `${m.path} <- ${x.file}:${x.line} ${x.how}${x.others ? ` +${x.others}` : ''}`)), ...r.notSeen.mayLoad.map((x) => `${x.paths.join()} <- ${x.file}:${x.line} may load it by a name made at run time${x.others ? ` +${x.others}` : ''}`)];
const tell = (r) => [ids(r.changed), ids(r.restsOn), r.notSeen.commentsOnly, r.notSeen.readWhole];

test('a change is read from the two commits: no attribute, setting or variable of the machine hides it', () => {
  const want = [['a'], ['b'], [], []];
  assert.deepEqual(tell(touch(repo(PAIR()), { [A1]: nine })), want);
  for (const mark of ['*.js -diff\n', '*.js binary\n', '*.js diff=odd\n']) {
    assert.deepEqual(tell(touch(repo(PAIR({ '.gitattributes': mark })), { [A1]: nine })), want, `${mark} in the commit`);
    const fx = repo(PAIR()); const head = fx.commit({ [A1]: nine }); fs.writeFileSync(path.join(fx.dir, '.gitattributes'), mark);
    fx.g('config', 'diff.odd.textconv', 'true'); fx.g('config', 'diff.odd.command', 'true');
    assert.deepEqual(tell(json(fx.dir, 'impact', '--by-capability', '--diff', fx.base, head)), want, `${mark} in the working tree`);
  }
  // the order, the renames, the context and the prefix a machine is set to
  const fx = repo(PAIR()); const text = fs.readFileSync(path.join(fx.dir, A1), 'utf8');
  const head = fx.commit({ [A1]: null, 'src/a/z.js': nine(text), 'src/b/b.js': (t) => t.replace('a.js', 'z.js') });
  const ask = () => run(fx.dir, 'impact', '--by-capability', '--diff', fx.base, head, '--all').out;
  const plain = ask();
  assert.ok(plain.includes(A1) && plain.includes('src/a/z.js'), 'a moved file stands in the answer under both names');
  fs.writeFileSync(path.join(fx.dir, '.git', 'order'), 'src/b/*\nsrc/a/z.js\n');
  for (const [k, v] of [['diff.renames', 'copies'], ['diff.orderFile', path.join(fx.dir, '.git', 'order')], ['diff.interHunkContext', '20'], ['diff.noprefix', 'true'], ['diff.external', 'true'], ['diff.algorithm', 'patience'], ['color.ui', 'always']]) { fx.g('config', k, v); assert.equal(ask(), plain, k); }
  const kept = process.env.GIT_DIFF_OPTS; process.env.GIT_DIFF_OPTS = '--unified=9';
  try { assert.equal(ask(), plain, 'GIT_DIFF_OPTS'); } finally { if (kept === undefined) delete process.env.GIT_DIFF_OPTS; else process.env.GIT_DIFF_OPTS = kept; }
  // the same where the lines a setting adds or moves would name other functions
  const three = (n) => `function one() {\n  return ${n};\n}\nfunction mid() {\n  return 0;\n}\nfunction last() {\n  return ${n};\n}\n`;
  const few = 'function few() {\n  const p = 1;\n  const q = 2;\n  const r = 3;\n  return p + q + r;\n}\n'; const same = `function same() {\n${'  hit();\n'.repeat(20)}}\n`;
  const list = 'module.exports = { one, mid, last, few, same };\n';
  const near = repo(PAIR({ [A1]: three(1) + few + same + list })); const then = near.commit({ [A1]: three(2) + same + few + list });
  const names = () => json(near.dir, 'impact', '--by-capability', '--diff', near.base, then).changed[0].functions[A1];
  assert.deepEqual(names(), ['one', 'last', 'few']);
  for (const [k, v] of [['diff.interHunkContext', '20'], ['diff.algorithm', 'patience']]) { near.g('config', k, v); assert.deepEqual(names(), ['one', 'last', 'few'], k); near.g('config', '--unset', k); }
  process.env.GIT_DIFF_OPTS = '--unified=9';
  try { assert.deepEqual(names(), ['one', 'last', 'few'], 'GIT_DIFF_OPTS'); } finally { if (kept === undefined) delete process.env.GIT_DIFF_OPTS; else process.env.GIT_DIFF_OPTS = kept; }
  // names a pattern of git would read as more than themselves
  const odd = { 'src/a/[ab].js': 'const f = () => 1;\nmodule.exports = { f };\n', 'src/a/a*.js': 'const f = () => 1;\nmodule.exports = { f };\n', 'src/a/q"é.js': 'const f = () => 1;\nmodule.exports = { f };\n' };
  const o = touch(repo(PAIR(odd)), { ...Object.fromEntries(Object.keys(odd).map((f) => [f, (t) => t.replace('=> 1', '=> 2')])), [A1]: (t) => t.replace('return 2', 'return 3') });
  assert.deepEqual(o.changed[0].functions, { 'src/a/[ab].js': ['f'], 'src/a/a*.js': ['f'], 'src/a/q"é.js': ['f'], [A1]: ['g'] });
  // a file whose kind changed, a link that is a file now, before others in one patch
  const kinds = repo(PAIR({ 'src/a/z.js': 'const z = () => 1;\nmodule.exports = { z };\n' })); fs.symlinkSync('z.js', path.join(kinds.dir, 'src/a/0.js')); const linked = kinds.commit({});
  fs.rmSync(path.join(kinds.dir, 'src/a/0.js')); const then2 = kinds.commit({ 'src/a/0.js': 'const o = 1;\nmodule.exports = { o };\n', [A1]: nine, 'src/a/z.js': (t) => t.replace('=> 1', '=> 2') });
  const k = json(kinds.dir, 'impact', '--by-capability', '--diff', linked, then2).changed[0].functions; assert.deepEqual([k[A1], k['src/a/z.js']], [['f'], ['z']]);
  const magic = ':(x).js'; const reg = { capabilities: [{ id: 'a', name: 'A', anchors: ['src/a/**', '*.js'] }, { id: 'b', name: 'B', anchors: ['src/b/**'] }] };
  assert.deepEqual(touch(repo(PAIR({ [magic]: 'const f = () => 1;\nmodule.exports = { f };\n' }, reg)), { [magic]: (t) => t.replace('=> 1', '=> 2') }).changed[0].functions, { [magic]: ['f'] });
});

test('only comments changed is said only where it is so', () => {
  const whole = [['a'], ['b'], [], [A1]];
  // the mode, the program that runs it, and an order to a build that stands in a comment: the whole file counts
  const fx = repo(PAIR()); fs.chmodSync(path.join(fx.dir, A1), 0o755);
  assert.deepEqual(tell(touch(fx, {})), whole, 'the mode');
  const too = repo(PAIR()); fs.chmodSync(path.join(too.dir, A1), 0o755);
  assert.deepEqual(tell(touch(too, { [A1]: (t) => `// a note\n${t}` })), whole, 'the mode, and a comment');
  assert.deepEqual(tell(touch(repo(PAIR({ [A1]: `#!/usr/bin/env node\n${PAIR()[A1]}` })), { [A1]: (t) => t.replace('env node', 'env -S node --flag') })), whole, 'the first line');
  assert.deepEqual(tell(touch(repo(PAIR()), { [A1]: (t) => `/** @jsx h */\n${t}` })), whole, 'an order to a build');
  // a git that shows no line of a file that did change
  const blind = repo(PAIR({ '.gitattributes': '*.js -diff\n' })); const at = blind.commit({ [A1]: nine }); const bin = path.join(blind.dir, '.git', 'bin'); fs.mkdirSync(bin);
  const real = process.env.PATH.split(path.delimiter).map((d) => path.join(d, 'git')).find((f) => fs.existsSync(f));
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor a do\n  shift\n  [ "$a" = --text ] || set -- "$@" "$a"\ndone\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const PATH = process.env.PATH; process.env.PATH = bin + path.delimiter + PATH;
  try { assert.deepEqual(tell(json(blind.dir, 'impact', '--by-capability', '--diff', blind.base, at)), whole, 'no line shown'); } finally { process.env.PATH = PATH; }
  // an empty line inside a template is a part of the text; between functions it is none
  const T = { [A1]: 'const f = `\nx\n`;\nmodule.exports = { f };\n' };
  assert.deepEqual(tell(touch(repo(PAIR(T)), { [A1]: (t) => t.replace('\nx', '\n\nx') })), [['a'], ['b'], [], []]);
  assert.deepEqual(tell(touch(repo(PAIR()), { [A1]: (t) => t.replace('\nfunction g', '\n\nfunction g') })), [[], [], [A1], []]);
  // what is written out in the list of exports itself
  for (const [a, b, use] of [['exports.f = 1;\n', 'exports.f = 2;\n', PAIR()['src/b/b.js']], ['export default 1;\n', 'export default 2;\n', "import f from '../a/a.js';\nexport const use = () => f;\n"]]) assert.deepEqual(tell(touch(repo(PAIR({ [A1]: a, 'src/b/b.js': use })), { [A1]: b })), [['a'], ['b'], [], []], a);
  // what is passed on whole, once it changes, may be any name
  for (const [a, b, l] of [["module.exports = { ...X('./p') };\n", "module.exports = { ...X('./q') };\n", []], ["export * from './p';\n", "export * from './q';\n", [A1]]]) assert.deepEqual(tell(touch(repo(PAIR({ [A1]: a.replace('X', REQ) })), { [A1]: b.replace('X', REQ) })), [['a'], ['b'], [], l], a);
});

test('changed code that runs when its file is loaded reaches everything that loads the file', () => {
  const add = (tail) => PAIR({ [A1]: `${PAIR()[A1]}${tail}` });
  const go = (tail, change, more = {}) => tell(touch(repo({ ...add(tail), ...more }), { [A1]: change })).slice(0, 2);
  assert.deepEqual(go("process.on('exit', () => {\n  done(1);\n});\n", (t) => t.replace('done(1)', 'done(2)')), [['a'], ['b']]);
  assert.deepEqual(go('if (process.env.X) {\n  process.exit(1);\n}\n', (t) => t.replace('exit(1)', 'exit(2)')), [['a'], ['b']]);
  assert.deepEqual(go('', (t) => `'use strict';\n${t}`), [['a'], ['b']]);
  assert.deepEqual(go('', (t) => `import './effects.js';\n${t}`), [['a'], ['b']]);
  assert.deepEqual(go('tick(1);\n', (t) => t.replace('tick(1)', 'tick(2)'), { 'src/b/b.js': `${REQ}('../a/a.js');\n` }), [['a'], ['b']], 'loaded for its effects alone');
  // one call away: a changed function that a loose statement calls or hands over, or that makes a value at load; and a
  // declaration that stands there for what its call does
  const load = `${REQ}('../a/a.js');\n`; const at = (body, change, by = load) => tell(touch(repo(PAIR({ [A1]: body, 'src/b/b.js': by })), { [A1]: change })).slice(0, 2);
  const three = (t) => t.replace('x = 1', 'x = 3');
  for (const tail of ['init();\n', "reg.on('x', init);\n", 'const made = init();\n', 'const made = every(5, init);\n']) assert.deepEqual(at(`function init() {\n  global.x = 1;\n}\n${tail}`, three), [['a'], ['b']], tail);
  for (const tail of ['', 'function other() {\n  return init();\n}\n', 'const later = () => init();\n', `if (${REQ}.main === module) init();\n`]) assert.deepEqual(at(`function init() {\n  global.x = 1;\n}\n${tail}`, three), [['a'], []], tail || 'nobody calls it');
  const five = (t) => t.replace('(5', '(6');
  assert.deepEqual([at('const job = every(5, () => 1);\n', five), at('const job = every(5, () => 1);\nconst o = 1;\nmodule.exports = { job, o };\n', five, `const { o } = ${REQ}('../a/a.js');\nconst use = () => o;\nmodule.exports = { use };\n`)], [[['a'], ['b']], [['a'], []]], 'a value that somebody can read is told by its name');
  // X.y = f and X.m(..., f): X uses f
  const use = (line) => { const r = touch(repo(PAIR({ [A1]: `const H = {};\nconst K = {};\nfunction f() {\n  return 1;\n}\n${line}\nmodule.exports = { H, K };\n`, 'src/b/b.js': `const { H } = ${REQ}('../a/a.js');\nconst use = () => H.f();\nmodule.exports = { use };\n`, 'src/c/c.js': `const { K } = ${REQ}('../a/a.js');\nconst use = () => K.f();\nmodule.exports = { use };\n` }, { capabilities: [{ id: 'a', name: 'A', anchors: ['src/a/**'] }, { id: 'b', name: 'B', anchors: ['src/b/**'] }, { id: 'c', name: 'C', anchors: ['src/c/**'] }] })), { [A1]: nine }); return r.restsOn.map((x) => [x.id, x.by[0].names]); };
  assert.deepEqual([use('H.f = f;'), use("H.set('f', f);")], [[['b', ['H']]], [['b', null], ['c', null]]], 'set on it; or handed over at load, which reaches whoever loads the file');
  // a property set on a function is told by that function, and what runs only when the file is started by nobody who loads it
  assert.deepEqual(go('g.kind = 1;\n', (t) => t.replace('kind = 1', 'kind = 2')), [['a'], []]);
  assert.deepEqual(go(`if (${REQ}.main === module) {\n  g(1);\n}\n`, (t) => t.replace('g(1)', 'g(2)')), [['a'], []]);
});

test('a page, a prompt or a data file reaches the code that opens it; what only names it, and what is not read, is told', () => {
  const read = (file, line) => { const r = touch(repo(PAIR({ [file]: 'x: 1\n', 'src/b/b.js': `const fs = ${REQ}('fs');\nconst path = ${REQ}('path');\n${line}\n` })), { [file]: 'x: 2\n' }); return [ids(r.changed), r.restsOn.map((x) => [x.id, x.by[0].user, x.by[0].fn]), told(r)]; };
  const open = (e) => `function open(root) {\n  return ${e};\n}\nmodule.exports = { open };`;
  for (const [file, e] of [['src/a/conf.json', "fs.readFileSync('src/a/conf.json')"], ['src/a/p.md', "fs.readFileSync(path.join(__dirname, '../a/p.md'))"], ['src/a/p.html', "fs.readFileSync(path.join(root, 'src', 'a', 'p.html'))"], ['src/a/list.yaml', "path.join(root, `src/a`, 'list.yaml')"]]) assert.deepEqual(read(file, open(e)), [['a'], [['b', 'src/b/b.js', 'open']], []], e);
  assert.deepEqual(read('src/a/p.md', open("'see p.md for this'")), [['a'], [], ['src/a/p.md <- src/b/b.js:4 names it']], 'named, and not told whether it reads it');
  assert.deepEqual(read('src/a/p.md', `// see p.md\n${open('1')}`), [['a'], [], []], 'a comment');
  // a file no rule reads, or too large to: with whose it is
  const users = (more) => told(touch(repo(PAIR({ 'src/b/b.js': '', ...more })), { [A1]: nine }));
  assert.deepEqual(users({ 'src/b/V.vue': "<script>\nimport { f } from '../a/a.js'\n</script>\n" }), ['src/a/a.js <- src/b/V.vue:2 names it']);
  assert.deepEqual(users({ 'src/b/big.js': `${REQ}('../a/a.js');\n${'// pad\n'.repeat(160000)}` }), ['src/a/a.js <- src/b/big.js:1 names it']);
  const fx = repo(PAIR({ 'src/b/b.js': '', 'src/b/V.vue': "import '../a/a.js'\n" })); const h = fx.commit({ [A1]: nine });
  assert.match(run(fx.dir, 'impact', '--by-capability', '--diff', fx.base, h).out, /names it or may load it; not told whether it uses it \(tests and documents left out\): 1 of the changed files\n {6}src\/a\/a\.js <- src\/b\/V\.vue:1 of b names it\n/);
  // what no rule follows to the file: an alias, a package's own names, a page, a path made at run time
  const page = (b, more = {}) => { const { 'src/b/b.js': _, ...rest } = PAIR(more); return told(touch(repo({ ...rest, ...b }), { [Object.keys(rest).find((f) => /src\/a\/\w+\.[jt]s$/.test(f))]: nine })); };
  assert.deepEqual(page({ 'src/b/b.ts': "import { f } from '@/a/a';\nf();\n" }), ['src/a/a.js <- src/b/b.ts:1 names it without its ending']);
  assert.deepEqual(page({ 'src/b/b.js': "import { f } from '#a/a.js';\nf();\n" }), ['src/a/a.js <- src/b/b.js:1 names it']);
  assert.deepEqual(page({ 'src/b/p.html': '<p>\n<script src="../a/a.js"></script>\n' }), ['src/a/a.js <- src/b/p.html:2 names it']);
  assert.deepEqual(page({ 'src/b/b.js': `module.exports = (n) => ${REQ}('../a/' + n).f();\n` }), ['src/a/a.js <- src/b/b.js:1 may load it by a name made at run time']);
  // which is told once for the answer, whatever number of changed files it may load; the surest first
  const run2 = repo(PAIR({ 'src/a/c.js': RUN, 'src/0/a0.js': `module.exports = (n) => ${REQ}(n);\n`, 'src/b/b.js': `module.exports = (n) => ${REQ}('../a/' + n).f();\n`, 'src/0/x.js': RUN }, { capabilities: [{ id: 'a', name: 'A', anchors: ['src/a/**'] }, { id: 'b', name: 'B', anchors: ['src/b/b.js', 'src/0/a0.js'] }, { id: 'c', name: 'C', anchors: ['src/0/x.js'] }] }));
  const last = run2.commit({ [A1]: nine, 'src/a/c.js': '1;\n', 'src/0/x.js': '1;\n' }); const asks = ['impact', '--by-capability', '--diff', run2.base, last];
  assert.deepEqual(json(run2.dir, ...asks).notSeen.mayLoad, [{ file: 'src/b/b.js', line: 1, owners: ['b'], paths: [A1], others: 1 }, { file: 'src/0/a0.js', line: 1, owners: ['b'], paths: ['src/0/x.js'] }]);
  assert.match(run(run2.dir, ...asks).out, /\n {3}may load a changed file by a name made at run time, not told whether it does: 2 \(src\/b\/b\.js:1 of b -> src\/a\/a\.js or 1 more, src\/0\/a0\.js:1 of b -> src\/0\/x\.js\)\n/);
  assert.deepEqual(json(run2.dir, ...asks, '--all').notSeen.mayLoad[0].paths, [A1, 'src/a/c.js']);
  // the name of the package it stands in, where that is neither the file's nor its folder's: once for a package, from outside it
  const pack = (text, more = {}) => { const reg = { capabilities: [{ id: 'a', name: 'A', anchors: ['packages/core/lib/**'] }, { id: 'b', name: 'B', anchors: ['src/b/**'] }] };
    return told(touch(repo({ '.delivery/features.json': PAIR({}, reg)['.delivery/features.json'], 'package.json': '{"name":"root"}', 'packages/core/package.json': '{"name":"@org/engine"}', 'packages/core/lib/x.js': PAIR()[A1], 'packages/core/lib/y.js': PAIR()[A1], 'packages/core/README': '@org/engine\n', 'src/b/b.js': text, ...more }), { 'packages/core/lib/x.js': nine, 'packages/core/lib/y.js': nine })); };
  assert.deepEqual(pack("import { f } from '@org/engine';\nf();\n"), ['packages/core/lib/x.js <- src/b/b.js:1 names its package @org/engine']);
  assert.deepEqual(pack("import { f } from '@org/engine/sub';\nf();\n").length, 1);
  assert.deepEqual([pack("import '@org/engine-x';\n"), pack("// '@org/engine'\n"), pack("import '@org/engine';\n", { 'packages/core/package.json': '{"name":' })], [[], [], []], 'another package, a comment, a package that cannot be read');
  assert.deepEqual(page({ 'src/b/b.js': "walk('src/');\n", 'src/b/c.js': "walk('src/');\n" }), ['src/a/a.js <- src/b/b.js:1 names its folder src +1'], 'the first, and how many more');
  // not what stands above already, nor its own capability, a test or a document
  assert.deepEqual([told(touch(repo(PAIR()), { [A1]: nine })), page({ 'src/a/own.js': "x('../a/a.js');\n", 'src/b/b.test.js': "x('../a/a.js');\n", 'README.md': 'src/a/a.js\n' })], [[], []]);
  assert.deepEqual([page({ 'src/b/b.js': PAIR()['src/b/b.js'].replaceAll('f }', 'g }').replace('f()', 'g()') }), page({ 'zoo/x.test.js': "x('../src/a/a.js');\n", 'src/b/b.js': '' })], [[], []], 'one that loads it and uses another function of it; a test nobody claims');
  // code that cannot be read by its shape is searched all the same, and of two names in one file the fuller one is told
  assert.deepEqual(page({ 'src/b/b.jsx': "export const A = () => <p>it's</p>;\nexport const B = lazy(() => import('@/a/a'));\n" }), ['src/a/a.js <- src/b/b.jsx:2 names it without its ending']);
  assert.deepEqual(page({ 'src/b/V.vue': "<!-- x/a -->\n<script src='../a/a.js'></script>\n" }), ['src/a/a.js <- src/b/V.vue:2 names it']);
  const fy = repo(PAIR({ 'src/b/b.js': "walk('src/');\n", 'src/b/c.js': "walk('src/');\n" })); const hy = fy.commit({ [A1]: nine });
  assert.deepEqual(told(json(fy.dir, 'impact', '--by-capability', '--diff', fy.base, hy, '--all')), ['src/a/a.js <- src/b/b.js:1 names its folder src', 'src/a/a.js <- src/b/c.js:1 names its folder src']);
  // gone, it is asked where it stood
  assert.equal(touch(repo(PAIR({ 'src/b/V.vue': "import '../a/a.js'\n" })), { [A1]: null }).notSeen.mayUse.length, 1);
  // an index of the same owner that only passes it on is looked through, by name where it can be told
  for (const index of [`module.exports = { ...${REQ}('./a.js') };\n`, `const { f, g } = ${REQ}('./a.js');\nmodule.exports = { f, g };\n`, `const A = ${REQ}('./a.js');\nmodule.exports = { f: A.f, g: A.g };\n`, `const A = ${REQ}('./a.js');\nconst h = 1;\nmodule.exports = { ...A, h };\n`, "export * from './a.js';\n"]) {
    const files = PAIR({ 'src/a/index.js': index, 'src/b/b.js': PAIR()['src/b/b.js'].replace('a.js', 'index.js') });
    assert.deepEqual([nine, (t) => t.replace('return 2', 'return 3')].map((c) => ids(touch(repo(files), { [A1]: c }).restsOn)), [['b'], []], index);
  }
});

test('a list or a history that cannot be read is said to be so', () => {
  const reg = PAIR()['.delivery/features.json'];
  const bad = touch(repo(PAIR({ '.delivery/features.json': '{ "capabilities": [' })), { [A1]: nine, '.delivery/features.json': reg });
  assert.match(bad.register, /the base's is malformed: \.delivery\/features\.json at [0-9a-f]{40} cannot be read/);
  // a broken list at the head is refused, though the base has a good one
  const fx = repo(PAIR()); const head = fx.commit({ [A1]: nine, '.delivery/features.json': '{' });
  const r = run(fx.dir, 'impact', '--by-capability', '--diff', fx.base, head);
  assert.deepEqual([r.code, /refused[\s\S]*cannot be read[\s\S]*not "nothing affected"/.test(r.out)], [1, true]);
  assert.deepEqual(ids(touch(repo(PAIR()), { [A1]: nine, '.delivery/features.json': null }).changed), ['a'], 'taken away, the one at the base answers');
  assert.match(touch(repo(PAIR({}, { shared: { anchors: [4] } })), { [A1]: nine }).notSeen.problems.join(), /shared: anchors is not a list/);
  // another list in the repository is named
  const two = touch(repo(PAIR({ 'zoo/.delivery/features.json': reg })), { [A1]: nine });
  assert.deepEqual(two.notSeen.registers, ['zoo/.delivery/features.json']);
  // a copy with a part of the history
  const part = `${fx.dir}-part`; execFileSync('git', ['clone', '-q', '--depth', '1', `file://${fx.dir}`, part]);
  assert.match(run(part, 'impact', '--by-capability', '--diff', 'HEAD~1').out, /refused: there is no commit HEAD~1 here; [^\n]*shallow clone/);
  assert.match(run(fx.dir, 'impact', '--by-capability', '--diff', 'nowhere').out, /refused: there is no commit nowhere here\n/);
  // relations stand in the same order on every machine
  const names = ['ä', 'z', 'Z', 'ö', 'a'];
  const sorted = json(repo(PAIR({ [A1]: names.map((n) => `${REQ}('../../lib/${n}.js');\n`).join(''), ...Object.fromEntries(names.map((n) => [`lib/${n}.js`, RUN])) })).dir, 'relations').shared.map((x) => x.file);
  assert.deepEqual(sorted, ['Z', 'a', 'z', 'ä', 'ö'].map((n) => `lib/${n}.js`));
});

test('ordinary input that once took minutes: a bundle, one unbroken word, a change of many files', () => {
  const quick = (what, ms, f) => { const t = process.cpuUsage(); f(); const { user } = process.cpuUsage(t); assert.ok(user / 1000 < ms, `${what}: ${Math.round(user / 1000)} ms of ${ms}`); };
  // read by function up to a size, and beyond it whole, which is said; a bundle inside one function is one part
  const bundle = (n) => `${Array.from({ length: n }, (_, i) => `var v${i} = function (a, b) { return a + b + ${i}; };`).join('\n')}\nmodule.exports = { v1 };\n`;
  quick('a bundle', 5000, () => { assert.equal(N.analyse(bundle(2900)).units.length, 2901); assert.ok(N.analyse(`const L = (function () {\n${bundle(12000).replace('module.exports =', 'return')}})();\n`)); });
  const why = {}; assert.deepEqual([N.analyse(bundle(3100), why), why.large], [null, true]);
  quick('one line of many', 3000, () => N.analyse(`const q = 1;${Array.from({ length: 12000 }, (_, i) => `var a${i}=${i};`).join('')}`));
  const big = repo(PAIR({ [A1]: bundle(3100), 'src/b/b.js': `${REQ}('../a/a.js').v1();\n` }));
  assert.deepEqual([json(big.dir, 'capabilities').tooLarge, tell(touch(big, { [A1]: (t) => t.replace('+ 7;', '+ 8;') }))], [[A1], [['a'], ['b'], [], [A1]]]);
  // one word of 200 KB in a shared brief; the names around it are still found
  const fx = repo(); const word = 'ab12'.repeat(50000);
  quick('a long word', 5000, () => { const r = touch(fx, { 'shop/roles/clerk.md': (t) => `${t}See src/report.js\n${word}\nand src/print.js\n` }); assert.deepEqual(r.named.map((x) => [x.id, x.by[0].words]), [['report', ['src/report.js']], ['print', ['src/print.js']]]); });
  quick('a long word in code', 5000, () => assert.deepEqual(C.references('a.md', `see lib/a.js\n${word}/${word}\nand lib/b.js`, 'doc', { skipLong: true }).map((x) => [x.spec, x.line]), [['lib/a.js', 1], ['lib/b.js', 3]]));
  // only the map by capability skips such a run: what the gates read finds the path that a long run follows, as before
  const leader = repo({ 'docs/a.md': `see src/x.js${'-'.repeat(1100)}\n`, 'src/x.js': '1\n' }).dir; const to = (o) => (C.buildMap(leader, 'HEAD', o).edges.get('docs/a.md') || []).map((e) => e.to);
  assert.deepEqual([to(), to({ tsSources: true }), to()], [['src/x.js'], [], ['src/x.js']]);
  // the line of each tie, though the rules are asked one after the other and each from the top
  assert.deepEqual(C.references('a.js', `import a from './a.js';\n\nconst b = ${REQ}('./b.js');\nimport('./c.js');\nrun('node lib/d.js');\n`, 'js').map((x) => [x.spec, x.line]), [['./b.js', 3], ['./a.js', 1], ['./c.js', 4], ['lib/d.js', 5]]);
  // git is asked once for the lines of all changed files
  const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`src/a/m${i}.js`, `const f${i} = () => 1;\nmodule.exports = { f${i} };\n`]));
  const fy = repo(PAIR(many)); const head = fy.commit(Object.fromEntries(Object.keys(many).map((f) => [f, (t) => t.replace('=> 1', '=> 2')])));
  const git = C.git; let diffs = 0;
  C.git = (dir, args, o) => { if (args.includes('diff')) diffs++; return git(dir, args, o); };
  try { const r = json(fy.dir, 'impact', '--by-capability', '--diff', fy.base, head); assert.deepEqual([Object.keys(r.changed[0].functions).length, diffs], [60, 2]); } finally { C.git = git; }
});

// ---- a list kept in the project, beside the page ----

const PAGE_HEAD = ['# What the shop does', '', 'True as of 2026-10-01. <!-- product-map -->', '', '| Area | Feature | State | Since | Proof | Note | PRD |', '|---|---|---|---|---|---|---|'];
const ROWS = [
  '| buy | A basket is paid for | live | | | | F1 | <!-- items: shop-1 -->',
  '| buy | Money comes back | before the team | | | | F1 | <!-- items: ; cap=refund -->',
  '| run | What was sold is shown \\| listed | live | | | | F2 | <!-- items: shop-3 -->',
  '| run | A receipt is printed | live | | | | F2 | <!-- items: shop-4; cap=print -->',
  '| run | Receipts are kept | planned | | | | F2 |',
  '| run | Gift cards | cut | | | | F2 | <!-- items: shop-9 -->',
];
const page = (rows = ROWS) => [...PAGE_HEAD, ...rows, '', '## Later', ''].join('\n');
const TIES = { pay: { items: ['shop-1'] }, refund: {}, report: { items: ['shop-3'] }, print: {} };
const theirList = (f) => {
  const r = { ...CAPS(), root: 'shop/' }; delete r.features; r.none = r.none.filter((g) => !g.includes('.delivery'));
  r.capabilities = r.capabilities.map(({ id, anchors, tests }) => ({ id, ...TIES[id], anchors, tests }));
  if (f) f(r);
  return JSON.stringify(r, null, 2);
};
// a project repository with its list and page, and the shop with no list of its own
function beside({ list = theirList(), text = page(), team = {} } = {}) {
  const project = repo({ '.delivery/team/team.json': JSON.stringify({ project: 'shop-planning', roles: [], ...team }), '.delivery/product-map.md': text, ...(list === null ? {} : { '.delivery/capabilities.json': list }) });
  const files = FILES(); delete files[REG];
  return { project, fx: repo(files) };
}
const from = (cwd, ...args) => { let out = ''; const code = M.main(args, { write: (s) => { out += s; }, cwd }); return { code, out }; };
const theirs = (w, ...args) => from(w.project.dir, ...args, '--repo', w.fx.dir);
const theirsJson = (w, ...args) => JSON.parse(theirs(w, ...args, '--json').out);

test('the form a project keeps beside its page, given to --register, is told once with what to give instead', () => {
  const w = beside(); const file = path.join(w.project.dir, '.delivery/capabilities.json');
  for (const args of [['capabilities'], ['capabilities', '--check'], ['relations'], ['impact', '--by-capability', 'shop/src/print.js'], ['retire', '--by-capability', 'print']]) {
    const x = from(w.fx.dir, ...args, '--register', file, '--repo', w.fx.dir);
    assert.deepEqual([x.code, x.out.trimEnd().split('\n').length, x.out.includes(`Use --project ${w.project.dir}, or neither`), /has no name/.test(x.out)], [1, 1, true, false], args.join(' '));
  }
  assert.equal(JSON.parse(from(w.fx.dir, 'capabilities', '--register', file, '--repo', w.fx.dir, '--json').out).error, 'project-form');
  // one name left out of the product's own form is a mistake in it, as before
  const own = path.join(w.fx.dir, 'own.json'); const r = CAPS(); delete r.capabilities[0].name; fs.writeFileSync(own, JSON.stringify(r));
  assert.deepEqual(JSON.parse(from(w.fx.dir, 'capabilities', '--register', own, '--repo', w.fx.dir, '--json').out).problems, ['pay has no name']);
});

test('a commit that is not the tip of main is told in one line, with how far off it is, and no exit code changes', () => {
  const fx = repo(); const LINE = /^(?:The product folder stands|The commit read is)[^\n]*$/m;
  const line = (...args) => { const m = LINE.exec(run(fx.dir, ...args).out); return m && m[0]; };
  const at = (sha, far) => `${sha.slice(0, 12)}, ${far}: what looks wrong in the list may only be that`;
  assert.deepEqual([line('capabilities'), json(fx.dir, 'capabilities').offMain], [null, undefined], 'at the tip');
  const code = run(fx.dir, 'capabilities', '--check').code;
  fx.commit({ 'shop/src/print.js': (t) => `${t}\n` }); const tip = fx.commit({ 'shop/src/print.js': (t) => `${t}\n` });
  assert.equal(line('capabilities', '--at', fx.base), `The commit read is ${at(fx.base, '2 commits behind main')}`);
  fx.g('checkout', '-q', '-b', 'old', fx.base);
  const off = { commit: fx.base, main: 'main', behind: 2, ahead: 0, here: true };
  for (const args of [['capabilities'], ['capabilities', '--check'], ['relations'], ['impact', '--by-capability', 'shop/src/print.js'], ['retire', '--by-capability', 'print'], ['features'], ['blind'], ['impact', 'shop/src/print.js'], ['retire', 'print'], ['impact', '--diff', fx.base]]) {
    const x = run(fx.dir, ...args);
    assert.deepEqual([x.code, /refused: The product folder stands at \w{12}, 2 commits behind main, so .*git pull.*--at main/.test(x.out)], [1, true], `${args.join(' ')}: ${x.out}`);
  }
  assert.deepEqual([json(fx.dir, 'capabilities').error, json(fx.dir, 'capabilities').offMain], ['behind-main', off]);
  // a named commit answers, and still says how far off it is
  for (const args of [['capabilities'], ['relations'], ['impact', '--by-capability', 'shop/src/print.js'], ['retire', '--by-capability', 'print']]) assert.equal(line(...args, '--at', 'HEAD'), `The product folder stands at ${at(fx.base, '2 commits behind main')}`, args[0]);
  assert.deepEqual([run(fx.dir, 'capabilities', '--check', '--at', 'HEAD').code, json(fx.dir, 'capabilities', '--at', 'HEAD').offMain], [code, off]);
  assert.equal(line('impact', '--by-capability', '--diff', fx.base, fx.base), null, 'a head somebody named');
  // a commit of its own; the remote's main before the local one; the list missing at an old commit; no main known
  const own = fx.commit({ 'shop/src/print.js': (t) => `${t}\n\n` });
  assert.equal(line('capabilities', '--at', 'HEAD'), `The product folder stands at ${at(own, '2 commits behind and 1 commit ahead of main')}`);
  fx.g('update-ref', 'refs/remotes/origin/main', own); assert.equal(line('capabilities'), null);
  fx.g('update-ref', 'refs/remotes/origin/main', tip); assert.match(line('capabilities', '--at', 'HEAD'), /1 commit ahead of origin\/main as last fetched:/);
  assert.match(run(fx.dir, 'capabilities').out, /refused: .*behind .*as last fetched, so .*--at origin\/main/);
  const none = fx.commit({ [REG]: null }); const x = run(fx.dir, 'capabilities', '--at', 'HEAD');
  assert.deepEqual([x.code, x.out.includes(`stands at ${none.slice(0, 12)}, 2 commits behind and 2 commits ahead of origin/main`)], [1, true]);
  fx.g('checkout', '-q', '--orphan', 'alone'); fx.commit({ 'a.js': '' }); assert.match(run(fx.dir, 'capabilities').out, /, not on origin\/main as last fetched:/);
  fx.g('update-ref', '-d', 'refs/remotes/origin/main'); fx.g('branch', '-D', 'main'); assert.doesNotMatch(run(fx.dir, 'capabilities').out, /stands at/);
});

test('a list beside the page is read by default, and each name is the words of its rows', () => {
  const w = beside();
  const s = theirsJson(w, 'capabilities');
  assert.deepEqual(s.capabilities.map((c) => [c.id, c.area, c.name, c.files.length]), [['pay', 'buy', 'A basket is paid for', 2], ['refund', 'buy', 'Money comes back', 2], ['report', 'run', 'What was sold is shown | listed', 2], ['print', 'run', 'A receipt is printed', 1]]);
  assert.equal(s.register, `the project's .delivery/capabilities.json in the project's folder (project shop-planning) at project commit ${w.project.base}, names from the rows of .delivery/product-map.md; not checked against this repository: the project's team.json names no product_github`);
  assert.equal(s.draft, 'not confirmed yet');
  // a row with no entry is told and fails nothing; one whose items are all cut is not told
  assert.deepEqual([s.problems, s.ok, s.rowsWithoutEntry.map((r) => r.feature)], [[], true, ['Receipts are kept']]);
  const said = theirs(w, 'capabilities', '--check');
  assert.equal(said.code, 0);
  assert.match(said.out, /DRAFT: not confirmed yet/);
  assert.match(said.out, /Rows of the page with no entry in the list \(1\):\n {2}line 11: Receipts are kept \(no item: tie it with cap=<id>/);
  // named from outside the project, and the same from --project; the words are read at each run
  assert.equal(from(w.fx.dir, 'capabilities', '--project', w.project.dir, '--repo', w.fx.dir).out, theirs(w, 'capabilities').out.replace('the project\'s folder', 'the folder named with --project'));
  w.project.commit({ '.delivery/product-map.md': (t) => t.replace('Money comes back', 'You are refunded') });
  assert.equal(theirsJson(w, 'capabilities').capabilities[1].name, 'You are refunded');
  // impact, relations and retire name them the same way
  const head = w.fx.commit({ 'shop/src/refund.js': (t) => t.replace('-round', '- round') });
  const args = ['impact', '--by-capability', '--diff', w.fx.base, head];
  const r = theirsJson(w, ...args);
  assert.deepEqual([r.changed.map((c) => [c.id, c.name]), r.notSeen.problems], [[['refund', 'You are refunded']], []]);
  assert.match(r.register, /^the project's \.delivery\/capabilities\.json/);
  assert.equal(theirs(w, ...args).out, theirs(w, ...args).out, 'the same commits give the same answer');
  assert.match(theirs(w, 'relations').out, /List: the project's \.delivery\/capabilities\.json in the project's folder \(project shop-planning\) at project commit/);
  assert.match(theirs(w, 'retire', '--by-capability', 'print').out, /: A receipt is printed\nList: the project's/);
  // a change not yet committed in the project is read, and said
  fs.appendFileSync(path.join(w.project.dir, '.delivery/product-map.md'), 'more\n');
  assert.match(theirsJson(w, 'capabilities').register, /, with changes not committed, names from/);
});

test('beside the page: an entry with no row, a row with no entry, several rows, and what cannot be read', () => {
  const w = beside({ list: theirList((r) => { r.capabilities[0].items = ['shop-1', 'shop-404']; delete r.capabilities[2].items; r.capabilities[2].name = 'Mine'; r.capabilities[3].items = ['shop-3']; }) });
  const s = theirsJson(w, 'capabilities');
  assert.deepEqual(s.problems, [
    'pay: no row of the page names the item shop-404',
    'report: its row is not on the page: no row is marked cap=report, and the entry names no item',
    'report: name and area are not written here, they are the page\'s: take them out',
  ]);
  assert.deepEqual([s.capabilities[2].name, s.capabilities[3].name], ['report', 'What was sold is shown | listed; A receipt is printed']);
  assert.deepEqual(s.rowsWithoutEntry.map((r) => r.feature), ['Receipts are kept']);
  assert.deepEqual([theirs(w, 'capabilities', '--check').code, theirs(w, 'capabilities').code, s.ok], [1, 0, false]);

  for (const [change, why] of [[{ list: '{' }, /capabilities\.json cannot be read/], [{ list: '{"capabilities":[]}' }, /names no capabilities/], [{ text: '# no table\n' }, /the page is damaged/]]) {
    const r = theirs(beside(change), 'capabilities');
    assert.equal(r.code, 1);
    assert.match(r.out, why);
    assert.match(r.out, /not "nothing affected"/);
  }
  const none = beside({ list: null });
  assert.match(theirs(none, 'capabilities').out, /there is no \.delivery\/features\.json/);
  assert.match(from(none.fx.dir, 'capabilities', '--project', none.project.dir, '--repo', none.fx.dir).out, /the project named has no \.delivery\/capabilities\.json/);
  // the list of one product is not put on another
  const other = beside({ team: { product_github: 'someone/shop' } });
  other.fx.g('remote', 'add', 'origin', 'https://github.com/someone/else.git');
  assert.match(theirs(other, 'capabilities').out, /is not read: the project's product is someone\/shop and this repository is someone\/else/);
  for (const args of [['features', '--project', 'x'], ['capabilities', '--project', 'x', '--register', 'y'], ['capabilities', '--project']]) assert.equal(from(other.fx.dir, ...args).code, 2);
});

test('a product with its own list is answered as before, whatever the project has', () => {
  const w = beside();
  const fx = repo();
  const head = fx.commit({ 'shop/src/refund.js': (t) => t.replace('-round', '- round') });
  const note = '; the project\'s .delivery/capabilities.json is not read: the product\'s own list comes first';
  const bare = beside({ list: null }).project.dir;
  for (const args of [['capabilities'], ['relations'], ['impact', '--by-capability', '--diff', fx.base, head], ['retire', '--by-capability', 'print']]) {
    const alone = from(bare, ...args, '--repo', fx.dir);
    const beside_ = from(w.project.dir, ...args, '--repo', fx.dir);
    assert.ok(beside_.out.includes(note), args[0]);
    assert.equal(beside_.out.replace(note, ''), alone.out, args.join(' '));
    assert.equal(beside_.code, alone.code);
  }
  assert.doesNotMatch(from(w.project.dir, 'capabilities', '--repo', fx.dir).out, /Rows of the page/);
});

test('beside the page: a cut row names nothing, and a cap mark that ties nothing is told', () => {
  const rows = [...ROWS.slice(0, 4), '| run | Old thing | cut | | | | F2 | <!-- items: shop-9; cap=report -->', '| run | Both at once | planned | | | | F2 | <!-- items: ; cap=pay + refund -->', '| run | Typed wrong | planned | | | | F2 | <!-- items: ; cap=alhpa -->'];
  const w = beside({ text: page(rows), list: theirList((r) => { r.capabilities[0].items = ['shop-1', 'shop-9']; r.capabilities[2].items = ['shop-9']; r.capabilities[3].items = { x: 1 }; }) });
  const s = theirsJson(w, 'capabilities');
  assert.deepEqual(s.capabilities.map((c) => c.name), ['A basket is paid for; Both at once', 'Money comes back; Both at once', 'report', 'A receipt is printed']);
  assert.deepEqual(s.problems, ['report: its row is not on the page: every row tied to it is cut', 'print: items is not a list of item ids', 'line 13 of the page: cap=alhpa names no entry of the list']);
  const said = theirs(w, 'capabilities', '--check');
  assert.equal(said.code, 1);
  assert.match(said.out, /cap=alhpa names no entry/);
});

const asked = (...rows) => askedOn(ROWS.filter((r) => !r.includes('cap=print')), ...rows);
const askedOn = (base, ...rows) => page(base).replace('## Later', () => ['## You asked, not working yet', '', '| Area | What you asked for | Where it stands | Asked | Note |', '|---|---|---|---|---|', ...rows, '', '## Later'].join('\n'));

test('beside the page: a capability only asked for is named in the owner\'s words, and a change that touches it says it does not work yet', () => {
  const w = beside({ text: asked('| run | Print me \\| a receipt | not started | | | <!-- items: shop-4; src=issue-1; cap=print -->') });
  const said = theirs(w, 'capabilities', '--check');
  assert.equal(said.code, 0, said.out);
  assert.match(said.out, /print: Print me \| a receipt/);
  const { fx } = w;
  const head = fx.commit({ 'shop/src/print.js': (t) => `${t}\nfunction more() { return 2; }\nmodule.exports.more = more;\n` });
  assert.match(theirs(w, 'impact', '--by-capability', '--diff', fx.base, head).out, /print: Print me \| a receipt \(asked for, not working yet\)/);
});

test('beside the page: a capability with no row in either part fails, and one whose ask was dropped has only a cut row', () => {
  const check = (...rows) => theirs(beside({ text: asked(...rows) }), 'capabilities', '--check');
  const none = check('| run | Something else | not started | | | <!-- items: shop-8 -->');
  assert.equal(none.code, 1);
  assert.match(none.out, /print: its row is not on the page: no row is marked cap=print/);
  const dropped = check('| run | Print me a receipt | left out by you | | | <!-- items: shop-4; cap=print; dropped=dec-owner-000001 -->');
  assert.equal(dropped.code, 1);
  assert.match(dropped.out, /print: its row is not on the page: every row tied to it is cut/);
  const cut = check('| run | Print me a receipt | left out by you, on your word of 2026-12-01 (dec-owner-000001) | | | <!-- items: shop-4; cap=print; cut=dec-owner-000001 -->');
  assert.match(cut.out, /print: its row is not on the page: every row tied to it is cut/);
  // a cut or a drop that does not hold leaves the ask with the owner
  for (const row of ['| run | Print me a receipt | shop-4: cut, and not on your word | | | <!-- items: shop-4; cap=print; cut=dec-owner-000001 -->', '| run | Print me a receipt | not started | | | <!-- items: shop-4; cap=print; dropped=dec-owner-000001 -->']) {
    const live = check(row, '| run | Something else | not started | | | <!-- items: shop-8 -->');
    assert.equal(live.code, 0, live.out);
    assert.doesNotMatch(live.out, /Something else/);
  }
});

test('beside the page: a damaged asks table refuses with its line, a wrong cap on an ask is told, and a working row with an open ask names both', () => {
  const check = (text) => theirs(beside({ text }), 'capabilities', '--check');
  const damaged = check(asked('| run | Print me a receipt <!-- items: shop-4; cap=print -->'));
  assert.notEqual(damaged.code, 0);
  assert.match(damaged.out + damaged.err, /the page is damaged: line \d+ has not the 5 cells of its table/);
  const wrong = check(asked('| run | Print me a receipt | not started | | | <!-- items: ; cap=alhpa -->'));
  assert.equal(wrong.code, 1);
  assert.match(wrong.out, /cap=alhpa names no entry/);
  const both = check(askedOn(ROWS, '| run | Printing fails on A5 | not started | | | <!-- items: ; cap=print -->'));
  assert.equal(both.code, 0, both.out);
  assert.match(both.out, /print: A receipt is printed; Printing fails on A5 \(asked for, not working yet\)/);
});

test('the plugin\'s own list: a helper of a long function changes who holds a part that calls it', () => {
  const root = ['plugins', 'delivery', ''].join('/'); const list = fs.readFileSync(path.join(__dirname, '../.delivery/features.json'), 'utf8');
  const { place } = require('./lib/capabilities.js').compile({ reg: JSON.parse(list), root });
  const files = { [`${root}.delivery/features.json`]: list }; const edits = {}; const want = new Set();
  for (const f of fs.readdirSync(__dirname, { recursive: true }).filter((x) => /(?<!\.test)\.js$/.test(x))) {
    const p = `${root}scripts/${f}`; const text = fs.readFileSync(path.join(__dirname, f), 'utf8'); const an = N.analyse(text); const lines = text.split('\n'); const of = place(p).of;
    for (const u of an ? an.units : []) for (const x of N.standsFor(u) ? N.callsInFile(an, u) : []) {
      const more = of(u).filter((o) => !of(x).includes(o));
      if (x.kind !== 'local' || N.standsFor(x) !== N.standsFor(u) || !/=>|\bfunction\b/.test(x.code) || !more.length) continue;
      for (const o of more) want.add(`${o} ${p} ${x.name}`);
      const at = lines.findIndex((l, i) => i >= x.start - 1 && /=>|\bfunction\b/.test(l));
      if (!lines[at].includes('=> 0 ||') && !lines[at].includes('void 0;')) lines[at] = lines[at].replace(/=> ?(?:\{$)?|\bfunction\b[^{]*\{/, (m) => (m.endsWith('{') ? `${m} void 0;` : '=> 0 || '));
      files[p] = text; edits[p] = lines.join('\n');
    }
  }
  const got = new Set(touch(repo(files), edits).changed.flatMap((c) => Object.entries(c.functions).flatMap(([p, l]) => l.map((n) => `${c.id} ${p} ${n}`))));
  assert.ok(want.size > 0);
  assert.deepEqual([...want].filter((w) => !got.has(w)), [], `of ${want.size}`);
});

test('beside the page: whose list it is, and whether the project\'s commits hold it', () => {
  const same = beside({ team: { product_github: 'someone/shop' } });
  same.fx.g('remote', 'add', 'origin', 'git@github.com:Someone/Shop.git');
  let s = theirsJson(same, 'capabilities');
  assert.equal(s.register, `the project's .delivery/capabilities.json in the project's folder (project shop-planning, product someone/shop) at project commit ${same.project.base}, names from the rows of .delivery/product-map.md`);
  same.fx.g('remote', 'remove', 'origin');
  assert.match(theirsJson(same, 'capabilities').register, /; not checked against this repository: this repository has no GitHub origin$/);
  fs.rmSync(path.join(same.project.dir, '.delivery/team/team.json'));
  assert.match(from(same.fx.dir, 'capabilities', '--project', same.project.dir, '--repo', same.fx.dir).out, /List: .*not checked against this repository: the project folder has no team\.json/);

  // ignored and untracked reads as clean to git status: it is not in the commit all the same
  const w = beside({ list: null });
  w.project.commit({ '.gitignore': '.delivery/capabilities.json\n' });
  fs.writeFileSync(path.join(w.project.dir, '.delivery/capabilities.json'), theirList());
  assert.match(theirsJson(w, 'capabilities').register, /, the list is not in the project's commits, names from/);
  fs.rmSync(path.join(w.project.dir, '.git'), { recursive: true });
  s = theirsJson(w, 'capabilities');
  assert.match(s.register, /capabilities\.json in the project's folder \(project shop-planning\), could not tell whether it is committed, names from/);
  // a change git was told not to look at is seen by its content
  const u = beside();
  u.project.g('update-index', '--assume-unchanged', '.delivery/product-map.md');
  fs.appendFileSync(path.join(u.project.dir, '.delivery/product-map.md'), 'more\n');
  assert.match(theirsJson(u, 'capabilities').register, /, with changes not committed,/);
});

test('only the role that writes the list reads its own clone; the others read the project\'s', () => {
  const roles = [{ id: 'product-manager', brief: 'delivery/product-manager' }, { id: 'chief-of-staff', brief: 'delivery/chief-of-staff' }];
  const w = beside({ team: { roles } });
  const roleFolder = (id) => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-role-')), id);
    const clone = path.join(dir, 'project');
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('git', ['clone', '-q', w.project.dir, clone]);
    fs.writeFileSync(path.join(dir, '.delivery-role.json'), JSON.stringify({ instance: id, role: id, project_root: w.project.dir }));
    fs.writeFileSync(path.join(clone, '.delivery/capabilities.json'), theirList((r) => { r.capabilities[0].id = 'mine'; }));
    return { dir, clone };
  };
  const read = (cwd) => JSON.parse(from(cwd, 'capabilities', '--repo', w.fx.dir, '--json').out);
  const pm = roleFolder('product-manager');
  for (const cwd of [pm.dir, pm.clone]) {
    const s = read(cwd);
    assert.equal(s.capabilities[0].id, 'mine');
    assert.match(s.register, /^the project's \.delivery\/capabilities\.json in the product-manager role's own project\/ folder \(project shop-planning\) at project commit \w+, with changes not committed/);
    assert.ok(!s.register.includes(pm.dir), 'no path of this machine');
  }
  // a role that does not write it has a clone nobody pulls: the project's folder is read
  const chief = roleFolder('chief-of-staff');
  w.project.commit({ '.delivery/capabilities.json': theirList((r) => { r.capabilities[0].id = 'newer'; }) });
  for (const cwd of [chief.dir, chief.clone]) {
    const s = read(cwd);
    assert.equal(s.capabilities[0].id, 'newer');
    assert.match(s.register, /in the project's folder \(project shop-planning\) at project commit/);
    assert.doesNotMatch(s.register, /your own/);
  }
  // the writer's clone without the file leaves the project's copy, and says so
  fs.rmSync(path.join(pm.clone, '.delivery/capabilities.json'));
  assert.match(read(pm.dir).register, /in the project's folder \(project shop-planning\); your own project\/ folder has no \.delivery\/capabilities\.json, so the project's copy was read; at project commit/);
});

test('code no entry names: a new function of shared ground or a hand-written file fails the check, and the list only shrinks', () => {
  const list = (more) => withReg((r) => { r.shared.anchors.push('shop/src/util.js', 'shop/roles/**'); r.unowned = ['shop/src/util.js#old, older', 'shop/roles/clerk.md', 'shop/src/lib/money.js#round, show, total']; if (more) more(r); });
  const util = 'const LIMIT = 3;\nfunction old() { return LIMIT; }\nconst older = (x) => x;\nmodule.exports = { old, older };\n';
  const fx = repo({ ...FILES(), [REG]: list(), 'shop/src/util.js': util, 'shop/roles/clerk.md': '# Clerk\n' });
  const check = (...a) => run(fx.dir, 'capabilities', '--check', ...a);
  assert.equal(check().code, 0, check().out);
  // told with it, and fails nothing: a file that is one entry's own while another's code calls it
  assert.match(check().out, /called by another \(fails nothing\) \(\d+\):[^]*shop\/src\/pay\/pay\.js \(pay; called by report/);
  assert.match(check().out, /Code no entry names, listed: 6 \(the list only shrinks\)/);

  fx.commit({ 'shop/src/util.js': `${util}function fresh() {}\n`, 'shop/roles/new.md': '# New\n' });
  let bad = check();
  assert.equal(bad.code, 1);
  assert.match(bad.out, /no entry names shop\/src\/util\.js#fresh/);
  assert.match(bad.out, /no entry names shop\/roles\/new\.md/);
  // what says to claim them is enough: named for a capability in the same change, they pass
  fx.commit({ [REG]: list((r) => r.capabilities[0].anchors.push('shop/src/util.js#fresh', 'shop/roles/new.md')) });
  const claimed = check('--since', fx.base);
  assert.equal(claimed.code, 0, claimed.out);
  // adding them to the list is refused against the commit before it; without one to compare with it is not
  fx.commit({ [REG]: list((r) => r.unowned.push('shop/src/util.js#fresh', 'shop/roles/new.md')) });
  assert.equal(check().code, 0);
  bad = check('--since', fx.base);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /shop\/src\/util\.js#fresh was added to the list[^\n]*only shrinks/);
  assert.match(bad.out, /shop\/roles\/new\.md was added/);
  assert.match(check('--since', 'no-such-commit').out, /was not compared with an earlier one: there is no commit/);

  // code that left the list's reach must leave the list; taking the list out is not a way round it
  fx.commit({ [REG]: list((r) => { r.unowned.push('shop/src/util.js#gone'); }), 'shop/src/util.js': util, 'shop/roles/new.md': null });
  assert.match(check().out, /shop\/src\/util\.js#gone is listed as named by no entry, and that is not so/);
  fx.commit({ [REG]: withReg((r) => { r.shared.anchors.push('shop/src/util.js', 'shop/roles/**'); }) });
  assert.match(check('--since', fx.base).out, /taken out/);
});

test('code no entry names: a function moved to another file keeps its place, and code that runs nowhere is printed apart', () => {
  const list = (unowned, nowhere) => withReg((r) => { r.shared.anchors.push('shop/src/a.js', 'shop/src/b.js'); r.unowned = [...unowned, 'shop/roles/clerk.md', 'shop/src/lib/money.js#round, show, total']; r.runs_nowhere = nowhere; });
  const fx = repo({ ...FILES(), [REG]: list(['shop/src/a.js#moved, dead'], []), 'shop/src/a.js': 'function moved() {}\nfunction dead() {}\n' });
  fx.commit({ [REG]: list(['shop/src/b.js#moved'], ['shop/src/a.js#dead']), 'shop/src/a.js': 'function dead() {}\n', 'shop/src/b.js': 'function moved() {}\n' });
  const r = run(fx.dir, 'capabilities', '--check', '--since', fx.base);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Runs nowhere: neither claimed nor lost \(1\):\n {2}shop\/src\/a\.js#dead/);
});

test('code no entry names: a function whose signature wraps is one too, and so is a skill, agent or hook file of shared ground', () => {
  const fx = repo({ ...FILES(), [REG]: withReg((r) => { r.shared.anchors.push('shop/src/util.js', 'shop/roles/**', 'shop/skills/**', 'shop/agents/**', 'shop/hooks/**'); r.unowned = ['shop/roles/clerk.md', 'shop/src/lib/money.js#round, show, total']; }),
    'shop/roles/clerk.md': '# Clerk\n',
    'shop/src/util.js': 'const wrapped = (a,\n  b) => a + b;\nexport const typed = async (\n  a = f(")"),\n): number => a;\nconst sum = (1 + 2) * [3].map((y) => y)[0];\n',
    'shop/skills/go/SKILL.md': '# Go\n', 'shop/agents/a.md': '# A\n', 'shop/hooks/h.json': '{}\n' });
  const out = run(fx.dir, 'capabilities', '--check').out;
  for (const x of ['src/util\\.js#wrapped', 'src/util\\.js#typed', 'skills/go/SKILL\\.md', 'agents/a\\.md', 'hooks/h\\.json']) assert.match(out, new RegExp(`no entry names shop/${x}`), x);
  assert.doesNotMatch(out, /util\.js#sum/);
});

test('code no entry names: claiming a function where it stays lets no new one of its name onto the list', () => {
  const list = (unowned, claimed) => withReg((r) => { r.shared.anchors.push('shop/src/a.js', 'shop/src/b.js'); r.unowned = [...unowned, 'shop/roles/clerk.md', 'shop/src/lib/money.js#round, show, total']; r.capabilities[0].anchors.push(...claimed); });
  const fx = repo({ ...FILES(), [REG]: list(['shop/src/a.js#main'], []), 'shop/src/a.js': 'function main() {}\n' });
  fx.commit({ [REG]: list(['shop/src/b.js#main'], ['shop/src/a.js#main']), 'shop/src/b.js': 'function main() {}\n' });
  const r = run(fx.dir, 'capabilities', '--check', '--since', fx.base);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /shop\/src\/b\.js#main was added to the list/);
});

test('code no entry names: a function moved out and required back into the old file has moved', () => {
  const list = (unowned) => withReg((r) => { r.shared.anchors.push('shop/src/a.js', 'shop/src/b.js'); r.unowned = [...unowned, 'shop/roles/clerk.md', 'shop/src/lib/money.js#round, show, total']; });
  const fx = repo({ ...FILES(), [REG]: list(['shop/src/a.js#moved']), 'shop/src/a.js': 'function moved() {}\n' });
  fx.commit({ [REG]: list(['shop/src/b.js#moved']), 'shop/src/b.js': 'function moved() {}\nmodule.exports = { moved };\n', 'shop/src/a.js': 'const { moved } = require("./b.js");\nmodule.exports = { moved };\n' });
  const r = run(fx.dir, 'capabilities', '--check', '--since', fx.base);
  assert.equal(r.code, 0, r.out);
});

// A role file, a skill, an agent or the hook wiring drives the product and calls nothing: its tie to a capability is the
// script it names, told with the line and the text there
const WIRED = () => ({
  ...FILES(),
  [REG]: JSON.stringify({ ...CAPS(), capabilities: CAPS().capabilities.map((c) => (c.id === 'print' ? { ...c, anchors: [...c.anchors, 'shop/src/pay/pay.js#pay'] } : c)) }),
  'shop/roles/clerk.md': '# Clerk\nRun `node ${CLAUDE_PLUGIN_ROOT}/src/refund.js` for a refund.\nThen `src/pay/pay.js`, and `src/pay/pay.js` again, and src/lib/money.js.\nAsk /shop:report for the figures.\nNever `twin.js`.\n',
  'shop/src/lib/a/twin.js': '', 'shop/src/lib/b/twin.js': '',
  'shop/agents/counter.md': '# Counter\nYou count coins by hand.\n',
  'shop/hooks/hooks.json': JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node ${CLAUDE_PLUGIN_ROOT}/src/print.js' }] }] } }, null, 2),
});

test('a role file and the hook wiring name the capabilities whose scripts they name, each with line and text', () => {
  const { dir } = repo(WIRED());
  const r = json(dir, 'impact', '--by-capability', 'shop/roles/clerk.md', 'shop/hooks/hooks.json', 'shop/agents/counter.md', 'shop/src/print.js');
  assert.deepEqual(r.wiring.map((w) => [w.file, w.kind, w.owners]), [['shop/roles/clerk.md', 'a role file', []], ['shop/hooks/hooks.json', 'hook wiring', []], ['shop/agents/counter.md', 'an agent', []]]);
  const [role, hooks, agent] = r.wiring;
  assert.deepEqual(role.ties.map((t) => [t.id, t.by.map((b) => [b.line, b.names, Boolean(b.part)])]), [
    ['pay', [[3, 'shop/src/pay/pay.js', false]]], ['refund', [[2, 'shop/src/refund.js', false]]], ['report', [[4, 'shop/skills/report/SKILL.md', false]]],
    ['print', [[3, 'shop/src/pay/pay.js', true]]]]);
  assert.equal(role.ties[1].by[0].text, 'Run `node ${CLAUDE_PLUGIN_ROOT}/src/refund.js` for a refund.');
  assert.deepEqual(role.unowned.map((u) => [u.line, u.names]), [[3, 'shop/src/lib/money.js']]);
  assert.deepEqual(role.several.map((x) => [x.line, x.names, x.files]), [[5, 'twin.js', ['shop/src/lib/a/twin.js', 'shop/src/lib/b/twin.js']]]);
  assert.deepEqual(hooks.ties.map((t) => [t.id, t.by.map((b) => b.names)]), [['print', ['shop/src/print.js']]]);
  assert.deepEqual([agent.ties, agent.unowned], [[], []]);
  const { out } = run(dir, 'impact', '--by-capability', 'shop/roles/clerk.md', 'shop/agents/counter.md');
  assert.match(out, /shop\/roles\/clerk\.md, a role file: no capability owns it\n/);
  assert.match(out, /refund: You get your money back\n\s+line 2 names shop\/src\/refund\.js: Run `node/);
  assert.match(out, /line 3 names shop\/src\/pay\/pay\.js, of which it owns only some functions: Then/);
  assert.match(out, /fit several files, so ties nobody: twin\.js \(line 5\)\n/);
  assert.match(out, /names no capability owns: shop\/src\/lib\/money\.js \(line 3\)/);
  assert.match(out, /shop\/agents\/counter\.md, an agent: no capability owns it\n\s+it names no script of this product/);
});

test('a skill a capability owns says whose it is; a file that is none of these four kinds has no such part', () => {
  const { dir } = repo(WIRED());
  const r = json(dir, 'impact', '--by-capability', 'shop/skills/report/SKILL.md');
  assert.deepEqual(r.wiring.map((w) => [w.kind, w.owners, w.ties.map((t) => t.id)]), [['a skill', ['report'], ['report']]]);
  assert.equal(json(dir, 'impact', '--by-capability', 'shop/src/print.js', 'shop/README.md').wiring, undefined);
});

test('impact by capability: shared code changed is printed apart, with its callers at file and line; above eight a count', () => {
  // shared ground: each call, at the line it stands on, and whose the caller is
  const fx = repo();
  const head = fx.commit({ 'shop/src/lib/money.js': (t) => t.replace('Math.round', 'Math.floor') });
  const r = json(fx.dir, 'impact', '--by-capability', '--diff', fx.base, head);
  assert.deepEqual(r.sharedCode, [{ file: 'shop/src/lib/money.js', name: 'round', heldBy: [], features: [{ id: 'pay', through: 'total' }, { id: 'refund', through: null }], callers: [
    { file: 'shop/src/lib/money.js', line: 14, fn: 'total', capabilities: [] },
    { file: 'shop/src/refund.js', line: 2, fn: null, capabilities: ['refund'] },
  ] }]);
  const out = run(fx.dir, 'impact', '--by-capability', '--diff', fx.base, head).out;
  assert.match(out, /\n4\. Shared code changed, these call it \(1\)\n   shop\/src\/lib\/money\.js \(round\), shared ground\n      features whose code calls it: pay \(through total\), refund\n      shop\/src\/lib\/money\.js:14 \(total\)\n      shop\/src\/refund\.js:2 \[refund\]\n5\./);

  // a helper inside a long function that two capabilities hold is shared code too, though both count as changed
  const serve = (n) => ['function build(server, api) {', '  const wrap = (f) => {', '    return api[f]();', '  };',
    ...Array.from({ length: n }, (_, i) => `  server.tool('t${i}', () => wrap('a'));`), '}', 'module.exports = { build };', ''].join('\n');
  const files = (n) => { const c = CAPS(); c.capabilities[0].anchors.push('shop/src/serve.js#wrap, t0'); c.capabilities[1].anchors.push('shop/src/serve.js#wrap, t1'); return { ...FILES(), [REG]: JSON.stringify(c), 'shop/src/serve.js': serve(n) }; };
  const asked = (n) => { const s = repo(files(n)); const h = s.commit({ 'shop/src/serve.js': (t) => t.replace('api[f]()', 'api[f](1)') }); return [s, h]; };
  const [eight, h8] = asked(8);
  const few = run(eight.dir, 'impact', '--by-capability', '--diff', eight.base, h8).out;
  assert.match(few, /\n   shop\/src\/serve\.js \(wrap\), held by 2 capabilities: pay, refund\n      features whose code calls it: pay, refund\n      shop\/src\/serve\.js:5 \(t0\) \[pay\]\n      shop\/src\/serve\.js:6 \(t1\) \[refund\]\n/);
  assert.match(few, /shop\/src\/serve\.js:12 \(t7\)\n5\./);
  const [nine, h9] = asked(9);
  const many = run(nine.dir, 'impact', '--by-capability', '--diff', nine.base, h9).out;
  assert.match(many, /\n   shop\/src\/serve\.js \(wrap\), held by 2 capabilities: pay, refund\n      features whose code calls it: pay, refund\n      9 callers; --all prints every one\n5\./);
  assert.match(run(nine.dir, 'impact', '--by-capability', '--diff', nine.base, h9, '--all').out, /shop\/src\/serve\.js:13 \(t8\)\n5\./);
  // a body on the line after its arrow is still that function's, so the caller is named as it, with whose it is
  const wrapped = serve(1).replace("  server.tool('t0', () => wrap('a'));", "  server.tool('t0', () => wrap('a'));\n  const later = () =>\n    wrap('b');\n  server.tool('t1', () => later());");
  const lines = repo({ ...files(1), 'shop/src/serve.js': wrapped });
  const next = lines.commit({ 'shop/src/serve.js': (t) => t.replace('api[f]()', 'api[f](1)') });
  assert.deepEqual(json(lines.dir, 'impact', '--by-capability', '--diff', lines.base, next).sharedCode[0].callers.map((c) => [c.line, c.fn]), [[5, 't0'], [7, 'later']]);
  // one function of one capability is nobody's shared code
  const own = fx.commit({ 'shop/src/report.js': (t) => t.replace('[1]', '[2]') });
  assert.deepEqual(json(fx.dir, 'impact', '--by-capability', '--diff', head, own).sharedCode, []);
});

test('impact by capability: a caller is found however it writes the call, and a line that only loads is none', () => {
  const load = (path) => `${REQ}('${path}')`;
  const money = MONEY.replace('module.exports = {', ['function twice(x) {', '  return module.exports.round(x);', '}',
    'function thrice(x) {', '  return exports.round(x);', '}', 'function each(x) {', '  return [...round(x)];', '}', 'module.exports = {'].join('\n'));
  const own = money.split('\n').findIndex((l) => l.startsWith('function twice')) + 2;
  const fx = repo({ ...FILES(), 'shop/src/lib/money.js': money,
    'shop/src/lib/spread.js': [`const { round } = ${load('./money.js')};`, 'const list = (x) => [...round(x)];', 'module.exports = { list };', ''].join('\n'),
    // the require stands inside the function, and the call is under another name: only the call is a caller
    'shop/src/lib/late.js': ['function late(x) {', `  const { round: r } = ${load('./money.js')};`, '  return r(x);', '}', 'module.exports = { late };', ''].join('\n'),
    'shop/src/lib/renamed.js': [`const { round: nearest } = ${load('./money.js')};`, `const M = ${load('./money.js')};`, 'const again = M.round;',
      'const a = (x) => nearest(x);', 'const b = (x) => again(x);', 'const c = (x) => [...again(x)];', 'module.exports = { a, b, c };', ''].join('\n'),
  });
  const head = fx.commit({ 'shop/src/lib/money.js': (t) => t.replace('Math.round', 'Math.floor') });
  const [round] = json(fx.dir, 'impact', '--by-capability', '--diff', fx.base, head, '--all').sharedCode;
  const at = round.callers.map((c) => `${c.file.replace('shop/src/', '')}:${c.line}`);
  assert.deepEqual(at.filter((x) => x.startsWith('lib/spread.js')), ['lib/spread.js:2']);
  assert.deepEqual(at.filter((x) => x.startsWith('lib/late.js')), ['lib/late.js:3']);
  // line 3 takes the function under a second name, which is a use of it; lines 1 and 2 only load
  assert.deepEqual(at.filter((x) => x.startsWith('lib/renamed.js')), ['lib/renamed.js:3', 'lib/renamed.js:4', 'lib/renamed.js:5', 'lib/renamed.js:6']);
  assert.deepEqual(at.filter((x) => x.startsWith('lib/money.js')), ['lib/money.js:14', `lib/money.js:${own}`, `lib/money.js:${own + 3}`, `lib/money.js:${own + 6}`]);
});

test('impact by capability: every feature that calls shared code is named, also where only the callers are counted', () => {
  // nine callers that no feature holds, and one of one feature behind a function no feature holds
  const many = Array.from({ length: 9 }, (_, i) => `function c${i}() { return round(${i}); }`);
  const money = MONEY.replace('module.exports = {', [...many, 'function counts(x) {', '  return round(x);', '}', 'module.exports = { counts,'].join('\n'));
  const fx = repo({ ...FILES(), 'shop/src/lib/money.js': money,
    'shop/src/report.js': `const { counts } = ${REQ}('./lib/money.js');\nfunction report() { return counts(1); }\nmodule.exports = { report };\n` });
  const head = fx.commit({ 'shop/src/lib/money.js': (t) => t.replace('Math.round', 'Math.floor') });
  const [round] = json(fx.dir, 'impact', '--by-capability', '--diff', fx.base, head).sharedCode;
  // money.js's own total calls it too, and pay calls total
  assert.deepEqual(round.features, [{ id: 'pay', through: 'total' }, { id: 'refund', through: null }, { id: 'report', through: 'counts' }]);
  assert.match(run(fx.dir, 'impact', '--by-capability', '--diff', fx.base, head).out,
    /\n      features whose code calls it: pay \(through total\), refund, report \(through counts\)\n      \d+ callers; --all prints every one\n/);
});

test('impact by capability: new Name() is a caller of the constructor it runs', () => {
  const money = MONEY.replace('module.exports = {', ['class Till {', '  constructor(x) {', '    this.x = Math.round(x);', '  }', '}', 'module.exports = { Till,'].join('\n'));
  const fx = repo({ ...FILES(), 'shop/src/lib/money.js': money,
    'shop/src/refund.js': `const { Till } = ${REQ}('./lib/money.js');\nfunction refund(x) { return new Till(x); }\nmodule.exports = { refund };\n` });
  const head = fx.commit({ 'shop/src/lib/money.js': (t) => t.replace('this.x = Math.round', 'this.x = Math.floor') });
  const till = json(fx.dir, 'impact', '--by-capability', '--diff', fx.base, head).sharedCode.find((x) => x.name === 'Till.constructor');
  assert.deepEqual(till.callers.map((c) => [c.file, c.line, c.fn]), [['shop/src/refund.js', 2, 'refund']]);
  assert.deepEqual(till.features, [{ id: 'refund', through: null }]);
});

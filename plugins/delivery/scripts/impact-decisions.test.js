// scripts/impact-decisions.test.js — the Impact decisions table against what a story reaches.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ID = require('./lib/impact-decisions.js');

const reach = { features: [{ id: 'billing', hops: 0 }, { id: 'tax', hops: 1 }] };
const table = (...rows) => `## Impact decisions\n\n| Feature | Decision | Relation | Evidence |\n| - | - | - | - |\n${rows.join('\n')}\n\n## Next\n`;
const ok = (rid) => ({ ok: /^dec-/.test(rid), why: `${rid} does not verify`, text: 'remove Billing, and tax' });
const codes = (text, r = reach, extra = {}) => ID.check({ text, reach: r, root: os.tmpdir(), ownerRecord: ok, ...extra }).map((f) => `${f.level}:${f.code}`);

test('impact: no table blocks a story that reaches features; unknown reach warns; nothing reached needs nothing', () => {
  assert.deepEqual(codes('# story'), ['block:impact-undecided']);
  assert.match(ID.check({ text: '# story', reach, root: os.tmpdir() })[0].detail, /billing, tax are reached/);
  assert.deepEqual(codes('# story', { error: 'no map' }), ['warn:impact-undecided']);
  assert.deepEqual(codes('# story', { features: [] }), []);
});

test('impact: the share of live features is said, and 50% or more is a warning for the owner', () => {
  const of = (n, total) => ID.share({ features: [], live: { reached: ['a', 'b', 'c'].slice(0, n), total } });
  assert.equal(of(1, 3).line, 'Impact: 1/3 live features affected: a');
  assert.deepEqual(of(1, 3).findings, []);
  assert.equal(of(0, 2).line, 'Impact: 0/2 live features affected');
  for (const [n, total] of [[1, 2], [2, 3], [3, 3]]) assert.deepEqual(of(n, total).findings.map((f) => `${f.level}:${f.code}`), ['warn:impact-large'], `${n}/${total}`);
  assert.match(of(1, 2).findings[0].detail, /1\/2 live features affected: a\. That is 50% or more: the owner decides, once, when the sprint is declared/);
  assert.match(of(0, 0).line, /no live feature found/);
  const partly = (counted) => ID.share({ live: { reached: counted ? ['a'] : [], total: 3, counted, uncounted: ['x/new.js'] } });
  assert.equal(partly(1).line, 'Impact: at least 1/3 live features affected: a (not counted: x/new.js)');
  assert.equal(partly(0).line, 'Impact: share not known (not counted: x/new.js)');
  assert.deepEqual(partly(0).findings, []);
  assert.deepEqual(of(0, 0).findings, []);
  assert.deepEqual(ID.share({ error: 'no map' }), { line: '', findings: [] });
});

test('impact: a pull request that reaches more than its stories list is told, with the share', () => {
  const r = (ids, live, extra = {}) => ({ features: ids.map((id) => ({ id })), live: { reached: live, total: 4, uncounted: [], ...extra } });
  const story = table('| a | accept | none | x.js:1 |');
  assert.equal(ID.widened({ pr: 7, reach: r(['a'], ['a']), texts: [story] }), null);
  const one = ID.widened({ pr: 7, reach: r(['a', 'x:y'], ['a']), texts: [story] });
  assert.match(one, /^PR 7 reaches 1 feature its stories do not list: x:y\. Live features affected: 1\/4; its stories list 1 of those\./);
  assert.doesNotMatch(one, /50%/);
  assert.match(ID.widened({ pr: 7, reach: r(['a', 'b'], ['a', 'b']), texts: [story] }), /2\/4; its stories list 1 of those\. That is 50% or more\. Work goes on within what the sprint approved; hold it only for a regression that cannot be fixed/);
  // a live feature that only claims a new file is told too
  assert.match(ID.widened({ pr: 7, reach: r(['a'], ['a', 'c']), texts: [story] }), /do not list: c\./);
  // any story on the pull request can list a feature
  assert.equal(ID.widened({ pr: 7, reach: r(['a', 'b'], ['a', 'b']), texts: [story, table('| b | accept | none | x.js:1 |')] }), null);
  assert.match(ID.widened({ pr: 7, reach: r(['a'], ['a'], { uncounted: ['gone.js'] }), texts: [story] }), /only partly checked\. Not counted: gone\.js/);
  assert.match(ID.widened({ pr: 7, reach: { error: 'no map' }, texts: [story] }), /not checked: no map/);
});

test('impact: a sprint asks once: large stories to decide, unknown ones said, and the sprint altogether', () => {
  const s = (name, reached, uncounted = []) => ({ name, reach: { features: [], live: { reached, total: 4, counted: 1, uncounted } } });
  const r = ID.sprint([s('big.md', ['a', 'b']), s('small.md', ['c']), s('part.md', ['a'], ['x.js']), { name: 'blank.md', reach: { error: 'the story names no files' } }]);
  assert.deepEqual([r.decide, r.unknown, r.ask], [['big.md'], ['part.md', 'blank.md'], true]);
  const partly = ID.sprint([s('big.md', ['a', 'b'], ['x.js'])]);
  assert.deepEqual([partly.decide, partly.unknown], [['big.md'], ['big.md']]);
  assert.match(partly.lines.join('\n'), /Sprint altogether: at least 2\/4/);
  assert.equal(ID.sprint([s('small.md', ['a'])]).ask, false);
  assert.match(ID.sprint([s('small.md', ['a'])]).lines.at(-1), /^Nothing to ask the owner/);
  assert.equal(ID.sprint([{ name: 'none.md', reach: { features: [], live: { reached: [], total: 0, uncounted: [] } } }]).ask, true, 'no declared feature: not known');
  const text = r.lines.join('\n');
  assert.match(text, /big\.md: 2\/4 live features affected: a, b/);
  assert.match(text, /blank\.md: share not known \(the story names no files\)/);
  assert.match(text, /Sprint altogether: at least 3\/4 live features: a, b, c/);
  assert.match(text, /Decide now, take on all that work or prune first \(50% or more\): big\.md/);
  assert.doesNotMatch(text, /Together the sprint/);
  const apart = ID.sprint([s('one.md', ['a']), s('two.md', ['b'])]);
  assert.deepEqual(apart.decide, []);
  assert.equal(apart.ask, true);
  assert.match(apart.lines.join('\n'), /No story is known to reach 50%.*\nTogether the sprint reaches 50% or more: put that to the owner too\nASK THE OWNER/);
});

test('impact: every reached feature needs one decision with evidence', () => {
  assert.deepEqual(codes(table('| billing | accept | extends | src/bill.js:12 reads only |', '| tax | accept | none | src/tax.js:3 untouched |')), []);
  assert.deepEqual(codes(table('| billing | accept | extends | src/bill.js:12 |')), ['block:impact-missing']);
  assert.deepEqual(codes(table('| billing, tax | accept | none | src/x.js:1 |')), []);
  assert.deepEqual(codes(table('| billing | accept | none | src/x.js:1 |', '| billing | accept | none | src/x.js:1 |', '| tax | accept | none | a.js:1 |')), ['block:impact-duplicate']);
});

test('impact: evidence must resolve: accept needs file:line, decommission an owner record, guard a real property or test', () => {
  assert.deepEqual(codes(table('| billing | accept | none | looked fine |', '| tax | accept | none | a.js:1 |')), ['block:impact-evidence']);
  assert.deepEqual(codes(table('| billing | decommission | supersedes | dec-owner-1 |', '| tax | accept | none | a.js:1 |')), []);
  assert.deepEqual(codes(table('| billing | decommission | supersedes | the team agreed |', '| tax | accept | none | a.js:1 |')), ['block:impact-evidence']);
  const other = ID.check({ text: table('| billing | decommission | supersedes | dec-owner-1 |', '| tax | accept | none | a.js:1 |'), reach, root: os.tmpdir(), ownerRecord: () => ({ ok: true, text: 'use the blue theme' }) });
  assert.match(other.map((f) => f.detail).join(), /dec-owner-1 does not name billing in the owner's words/, 'a record about something else removes nothing');
  assert.deepEqual(codes(table('| billing | guard | extends | tests/missing.test.js |', '| tax | accept | none | a.js:1 |')), ['block:impact-evidence']);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'impact-'));
  fs.writeFileSync(path.join(root, 'bill.test.js'), '');
  assert.deepEqual(codes(table('| billing | guard | extends | bill.test.js |', '| tax | accept | none | a.js:1 |'), reach, { root }), []);
});

test('impact: a feature id with spaces, or starting with "feature", can be decided', () => {
  const r = { features: [{ id: 'User login', hops: 0 }, { id: 'feature-dev:go', hops: 1 }, { id: 'features', hops: 1 }] };
  const rows = (first) => table(`| ${first} | accept | none | a.js:1 |`, '| feature-dev:go | accept | none | a.js:1 |', '| features | accept | none | a.js:1 |');
  assert.deepEqual(codes(rows('User login'), r), []);
  assert.deepEqual(codes(rows('`User login`'), r), []);
  assert.deepEqual(codes(table('| User login, feature-dev:go features | accept | none | a.js:1 |'), r), []);
  assert.deepEqual(codes(table('| `User login`, `feature-dev:go`, features | accept | none | a.js:1 |'), r), []);
  // an id that is no longer reached stays one id when backticked
  assert.deepEqual(codes(table('| `Old thing` | guard | none | P-none |'), { features: [] }, { storyText: '' }).filter((c) => c.includes('shared-row')), []);
  assert.deepEqual(codes(table('| Feature(s) | Decision | Relation | Evidence |'), { features: [] }), []);
});

test('impact: a known conflict is never accepted; a missing reach blocks a table; an old reach row only warns', () => {
  assert.deepEqual(codes(table('| billing | accept | conflicts | a.js:1 |', '| tax | accept | none | a.js:1 |')), ['block:impact-conflict-accepted']);
  assert.deepEqual(codes(table('| billing | accept | none | a.js:1 |'), { error: 'no map' }), ['block:impact-reach']);
  assert.deepEqual(codes(table('| billing | accept | none | a.js:1 |', '| tax | accept | none | a.js:1 |', '| gone | accept | none | a.js:1 |')), ['warn:impact-unreached']);
  assert.deepEqual(codes(table('| billing | maybe | none | a.js:1 |', '| tax | accept | none | a.js:1 |')), ['block:impact-decision']);
});

test('impact: fences: a row per unfenced feature with a check and what it covers, or a verified owner record', () => {
  const text = '## Fences\n\n| Feature | Check | Covers |\n| - | - | - |\n| `User login`, billing | `make t | tee log` | the totals |\n| tax | dec-1 | cannot be checked |\n';
  const rows = ID.parseFences(text, ['User login', 'billing']);
  assert.deepEqual([rows[0].ids, rows[0].check], [['User login', 'billing'], 'make t | tee log']);
  const r = ID.fences({ texts: [text], unfenced: ['User login', 'billing', 'tax', 'new'], ownerRecord: (id) => ({ ok: id === 'dec-1', text: 'ship Tax without a check' }) });
  assert.deepEqual(ID.fences({ texts: [text], unfenced: ['tax'], ownerRecord: () => ({ ok: true, text: 'use the blue theme' }) }).missing, ['tax'], 'a record about something else waives nothing');
  assert.deepEqual([r.missing, r.waived], [['new'], ['tax']]);
  assert.deepEqual(ID.fences({ texts: [text], unfenced: ['tax'] }).missing, ['tax'], 'no verifier, no waiver');
});

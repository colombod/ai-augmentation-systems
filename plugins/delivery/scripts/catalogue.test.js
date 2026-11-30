// scripts/catalogue.test.js — the feature catalogue review on small products in temporary repositories.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const Cat = require('./catalogue.js');

// a fixture's relative require, built here so this file names no path that is not there
const uses = (name) => `${'require'}('./${name}.js');\n`;

function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'catalogue-'));
  let day = 0;
  const g = (...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: `2026-01-${String(day).padStart(2, '0')}T12:00:00Z`, GIT_COMMITTER_DATE: `2026-01-${String(day).padStart(2, '0')}T12:00:00Z` } });
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); };
  const commit = (subject, files = {}) => { for (const [f, text] of Object.entries(files)) put(f, text); day += 1; g('add', '-A'); g('commit', '-qm', subject); };
  g('init', '-q');
  return { root, g, put, commit };
}
const declare = (list) => JSON.stringify({ features: list.map(([id, anchors]) => ({ id, name: id, anchors })) });
const run = (argv) => { let out = ''; const code = Cat.main(argv, { write: (s) => { out += s; } }); return { code, out }; };
const read = (root) => { const r = JSON.parse(run(['--repo', root, '--json']).out); return { ...r, by: Object.fromEntries(r.features.map((f) => [f.id, f])) }; };

test('catalogue: says what each feature shares, and lists those with no link first, oldest first', () => {
  const p = repo();
  p.commit('add the lonely importer', { 'src/lonely.js': uses('lonely-lib'), 'src/lonely-lib.js': '' });
  p.commit('add the second lonely one', { 'src/later.js': '' });
  p.commit('add the shop', {
    'src/buy.js': uses('money'), 'src/sell.js': uses('money'), 'src/money.js': '',
    'src/menu.js': uses('help'), 'src/help.js': '',
    // two features whose documents name one document: a document is not shared code
    'docs/a.md': '[g](guide.md)\n', 'docs/b.md': '[g](guide.md)\n', 'docs/guide.md': 'guide\n',
    '.delivery/features.json': declare([['lonely', ['src/lonely.js']], ['later', ['src/later.js']], ['buy', ['src/buy.js']], ['sell', ['src/sell.js']], ['menu', ['src/menu.js']], ['help', ['src/help.js']], ['doc-a', ['docs/a.md']], ['doc-b', ['docs/b.md']], ['gone', ['src/gone.js']]]),
  });
  const r = read(p.root);
  const none = r.features.filter((f) => f.noLinkFound).map((f) => f.id);
  assert.deepEqual(none, ['lonely', 'later', 'doc-a', 'doc-b'], 'suspects first, the longest unchanged first; a shared document ties nothing');
  assert.deepEqual(r.by.lonely.ownCode, ['src/lonely-lib.js', 'src/lonely.js']);
  assert.deepEqual(r.by.buy.sharesWith, [{ id: 'sell', files: 1 }]);
  assert.deepEqual([r.by.buy.ownCode, r.by.buy.sharedCode], [['src/buy.js'], 1]);
  assert.deepEqual(r.by.help.subFeatures, ['menu']);
  assert.equal(r.by.help.noLinkFound, false);
  assert.equal(r.by.lonely.added.subject, 'add the lonely importer');
  assert.equal(r.by.buy.added.subject, 'add the shop');
  assert.deepEqual(r.withoutCode, ['gone']);
});

test('catalogue: history: the oldest start file, renames followed, changes to own code, odd names read literally', () => {
  const p = repo();
  p.commit('first start file', { 'src/old-name.js': 'const a = 1;\nconst b = 2;\nconst c = 3;\n' });
  p.commit('second start file', { 'src/second.js': '', 'src/[x].js': '', 'src/x.js': '', '.delivery/features.json': declare([['two', ['src/second.js', 'src/new-name.js']], ['odd', ['src/[x].js']]]) });
  p.g('mv', 'src/old-name.js', 'src/new-name.js');
  p.put('src/second.js', uses('helper'));
  p.commit('rename and add a helper', { 'src/helper.js': '' });
  p.commit('change only the helper', { 'src/helper.js': 'process.title = 1;\n' });
  p.commit('change a file the odd name would match as a pattern', { 'src/x.js': 'process.title = 2;\n' });
  const r = read(p.root);
  assert.equal(r.by.two.added.subject, 'first start file');
  assert.equal(r.by.two.lastChanged.subject, 'change only the helper');
  assert.equal(r.by.odd.lastChanged.subject, 'second start file');
  // a shallow copy cannot say when anything was added
  const shallow = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'catalogue-shallow-')), 'c');
  execFileSync('git', ['clone', '-q', '--depth', '1', `file://${p.root}`, shallow]);
  assert.deepEqual(read(shallow).by.two.added, { unread: 'the history is shallow' });
  assert.match(run(['--repo', shallow]).out, /added: not known \(the history is shallow\)/);
});

test('catalogue: use by name, in plugins that share a name too; a name outside any feature is shown, not counted', () => {
  const p = repo();
  const files = {
    'p/skills/ask/SKILL.md': 'Dispatch `p:deep-reader`, then `bare-helper`. Run /deploy after.\n',
    'p/agents/deep-reader.md': 'reads\n', 'p/agents/bare-helper.md': 'helps\n', 'p/agents/old-helper.md': 'helps\n',
    'p/commands/deploy.md': 'ships\n', 'p/README.md': 'old-helper was added for one job\n',
    'p/agents/note-taker.md': 'works beside the g-x plugin\n',
    'g-x/.claude-plugin/plugin.json': '{"name":"g-x"}', 'g-x/skills/g-x/SKILL.md': 'does it\n',
    'p/.claude-plugin/plugin.json': '{"name":"p"}',
    'q/.claude-plugin/plugin.json': '{"name":"p"}', 'q/skills/call/SKILL.md': 'Use `p:lone-one`.\n', 'q/agents/lone-one.md': 'x\n',
  };
  p.commit('add the plugins', files);
  const r = read(p.root);
  const id = (end) => r.features.find((f) => f.id.endsWith(end));
  assert.equal(id(':deep-reader').noLinkFound, false, 'plugin:name');
  assert.equal(id(':bare-helper').noLinkFound, false, 'a bare hyphenated name');
  assert.equal(id(':deploy').noLinkFound, false, '/command');
  assert.equal(id(':lone-one').noLinkFound, false, 'a plugin whose id carries its folder');
  assert.equal(id(':old-helper').noLinkFound, true);
  assert.deepEqual(id(':old-helper').namedElsewhere, ['p/README.md']);
  assert.equal(id('g-x:g-x').noLinkFound, true, 'naming a plugin is not using its skill');
  const text = run(['--repo', p.root]).out;
  assert.match(text, /\n {2}tied by name: p[^\n]*:ask/);
  assert.match(text, /also named outside any feature \(check\): p\/README\.md/);
});

test('catalogue: where links cannot be read the feature is unclear, never "no link found"; bad input is refused', () => {
  const p = repo();
  p.commit('add', { 'web/page.ts': "import { x } from '@/shared/x';\n", 'web/shared/x.ts': 'export const x = 1;\n', 'svc/Tool.cs': 'using Shared;\n', 'src/solo.py': 'print(1)\n',
    // the same import twice is followed once, and is no gap
    'src/twice.py': 'from . import solo\nfrom . import solo\n',
    '.delivery/features.json': declare([['page', ['web/page.ts']], ['tool', ['svc/Tool.cs']], ['solo', ['src/solo.py']]]) });
  const r = read(p.root);
  assert.match(r.by.page.unclear.join(), /local import\(s\) in js files were not followed/);
  assert.match(r.by.tool.unclear.join(), /a starting file the map cannot read/);
  assert.deepEqual(r.by.solo.unclear, []);
  assert.equal(r.features[0].id, 'solo', 'fully checked suspects first');
  const text = run(['--repo', p.root]).out;
  assert.match(text, /^Feature catalogue at [0-9a-f]{40}: 3 features with code; no link found for 1, and 2 more are unclear/);
  assert.match(text, /\nNO LINK FOUND solo \(declared\)/);
  assert.match(text, /\nUNCLEAR tool \(declared\)\n {2}cannot tell: a starting file/);
  assert.match(text, /its own name is not searched for/);
  assert.match(text, /text patterns, not by parsing code/);
  assert.equal(run(['--repo', p.root, '--at', 'no-such-ref']).code, 1);
  assert.equal(run(['--bad']).code, 2);
  assert.match(text, /structure, not use: .* never a reason to delete/);
});

// TRIAL: the story's criterion
test('catalogue: the closing line is the new wording of trial-01', () => {
  const p = repo();
  p.commit('add', { 'src/solo.py': 'print(1)\n', '.delivery/features.json': declare([['solo', ['src/solo.py']]]) });
  assert.match(run(['--repo', p.root]).out.trimEnd(), /no link found is a question to put to the owner, a reason to delete\. Before retiring: [^\n]*$/);
});

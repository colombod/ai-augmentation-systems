// scripts/catalogue.test.js — the feature catalogue review on a small product in a temporary repository.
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

function product() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'catalogue-'));
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); };
  const g = (...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: root, stdio: 'ignore' });
  g('init', '-q');
  put('src/lonely.js', uses('lonely-lib')); put('src/lonely-lib.js', '');
  put('docs/guide.md', 'guide\n');
  g('add', '-A'); g('commit', '-qm', 'add the lonely importer');
  put('src/buy.js', uses('money')); put('src/sell.js', uses('money')); put('src/money.js', '');
  // menu walks to help's starting file: a sub-feature, with no other code in common
  put('src/menu.js', uses('help')); put('src/help.js', '');
  // a plugin: one agent a skill calls by name, one nobody calls (a README naming it is no feature)
  put('p/.claude-plugin/plugin.json', '{"name":"p"}');
  put('p/skills/ask/SKILL.md', 'Dispatch `p:deep-reader` and wait.\n');
  put('p/agents/deep-reader.md', 'reads\n');
  put('p/agents/old-helper.md', 'helps\n');
  put('p/README.md', 'old-helper was added for one job\n');
  // a plugin whose skill carries the plugin's own name: mentioning the plugin is not using the skill
  put('g-x/.claude-plugin/plugin.json', '{"name":"g-x"}');
  put('g-x/skills/g-x/SKILL.md', 'does it\n');
  put('p/agents/note-taker.md', 'works beside the g-x plugin\n');
  put('.delivery/features.json', JSON.stringify({ features: [['lonely', ['src/lonely.js']], ['buy', ['src/buy.js']], ['sell', ['src/sell.js']], ['menu', ['src/menu.js']], ['help', ['src/help.js']], ['gone', ['src/gone.js']]].map(([id, anchors]) => ({ id, name: id, anchors })) }));
  g('add', '-A'); g('commit', '-qm', 'add the shop');
  return root;
}

const run = (argv) => { let out = ''; const code = Cat.main(argv, { write: (s) => { out += s; } }); return { code, out }; };

test('catalogue: says what each feature shares, and puts those standing alone first', () => {
  const r = JSON.parse(run(['--repo', product(), '--json']).out);
  const by = Object.fromEntries(r.features.map((f) => [f.id, f]));
  assert.deepEqual(r.features.filter((f) => f.standsAlone).map((f) => f.id).sort(), ['g-x:g-x', 'lonely', 'p:agent:note-taker', 'p:agent:old-helper']);
  assert.ok(r.features.slice(0, 4).every((f) => f.standsAlone), 'suspects first');
  assert.deepEqual(by['p:agent:deep-reader'].namedWith, ['p:ask']);
  assert.deepEqual(by['p:ask'].namedWith, ['p:agent:deep-reader'], 'the caller is tied too');
  assert.deepEqual(by.lonely.ownCode, ['src/lonely-lib.js', 'src/lonely.js']);
  assert.deepEqual(by.buy.sharesWith, [{ id: 'sell', files: 1 }]);
  assert.deepEqual([by.buy.ownCode, by.buy.sharedCode], [['src/buy.js'], 1]);
  assert.deepEqual(by.help.subFeatures, ['menu']);
  assert.equal(by.help.standsAlone, false);
  assert.deepEqual(by.menu.subFeatures, ['help']);
  assert.equal(by.lonely.added.subject, 'add the lonely importer');
  assert.equal(by.buy.added.subject, 'add the shop');
  assert.deepEqual(r.withoutCode, ['gone']);
});

test('catalogue: the report names the commit, the suspects and what it cannot show; bad input is refused', () => {
  const root = product();
  const text = run(['--repo', root]);
  assert.equal(text.code, 0, text.out);
  assert.match(text.out, /^Feature catalogue at [0-9a-f]{40}: 10 features with code, 4 standing alone/);
  assert.match(text.out, /text patterns, not by parsing code/);
  assert.match(text.out, /\nALONE lonely \(declared\)\n {2}code only it reaches: 2; shared code: 0\n {2}shares code with: none/);
  assert.match(text.out, /added: \d{4}-\d\d-\d\d [0-9a-f]+ add the lonely importer/);
  assert.match(text.out, /No code at this commit: gone/);
  assert.match(text.out, /structure, not use: .* never a reason to delete/);
  assert.equal(run(['--repo', root, '--at', 'no-such-ref']).code, 1);
  assert.equal(run(['--bad']).code, 2);
});

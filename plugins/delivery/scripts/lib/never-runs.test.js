// scripts/lib/never-runs.test.js — what an installed copy of a plugin never uses: the evaluations and the test files,
// and nothing that a shipped file loads, names or links, whatever folder it sits in.
require('../testing/role-env.js').clearRoleEnv();
require('../testing/own-tmp.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const N = require('./never-runs.js');

const P = 'plugins/app';
// a product with one plugin; branch(change) commits it on a branch of its own and returns the head
function product(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'never-runs-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: dir, encoding: 'utf8' }).trim();
  const put = (f, body) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), body); };
  git('init', '-q', '-b', 'main');
  const files = { [`${P}/.claude-plugin/plugin.json`]: '{"name":"app","version":"1.0.0"}', '.claude-plugin/marketplace.json': '{"plugins":[{"name":"app","version":"1.0.0"}]}',
    [`${P}/scripts/a.js`]: 'module.exports = 1;\n', [`${P}/scripts/a.test.js`]: 'require("./a.js");\n', [`${P}/scripts/testing/helper.js`]: 'x;\n',
    [`${P}/evals/run.js`]: 'require("./lib/parse.js");\n', [`${P}/evals/lib/parse.js`]: 'x;\n', [`${P}/evals/scenarios/one.json`]: '{}\n', ...extra };
  for (const [f, body] of Object.entries(files)) put(f, body);
  git('add', '-A'); git('commit', '-qm', 'base');
  let n = 0;
  const branch = (change) => { git('checkout', '-q', '-b', `b${++n}`, 'main'); change({ put, git, dir }); git('add', '-A'); git('commit', '-qm', 'change'); const sha = git('rev-parse', 'HEAD'); git('checkout', '-q', 'main'); return sha; };
  const verdict = (change) => N.pluginVerdict(N.read(dir, 'main', branch(change)), P);
  return { dir, git, put, branch, verdict };
}

test('never-runs: the list is the evaluations and the test files the suite finds, and nothing beside them', () => {
  for (const p of ['evals/run.js', 'evals/scenarios/builder/x.json', 'scripts/a.test.js', 'scripts/lib/a.test.js', 'hooks/scripts/a.test.js']) assert.equal(N.onList(`${P}/${p}`), true, p);
  for (const p of ['scripts/a.js', 'scripts/testing/run-tests.js', 'scripts/testing/fake.js', 'scripts/a.test.json', 'scripts/evals/a.js', 'skills/x/evals/a.md', 'skills/x/a.test.js', 'bin/a.test.js',
    'hooks/hooks.json', 'tests/a.js', 'evals.js', 'judge/questions.json', 'README.md', '.claude-plugin/plugin.json', '.delivery/features.json']) assert.equal(N.onList(`${P}/${p}`), false, p);
  for (const p of ['evals/run.js', 'scripts/a.test.js', 'src/evals/a.js']) assert.equal(N.onList(p), false, `${p} is in no plugin`);
});

test('never-runs: a change to tests and evaluations alone is one an installed copy never uses', () => {
  const p = product();
  assert.deepEqual(p.verdict(({ put }) => { put(`${P}/evals/scenarios/one.json`, '{"a":1}\n'); put(`${P}/evals/new.test.js`, 'x;\n'); put(`${P}/scripts/a.test.js`, 'require("./a.js"); // more\n'); }), { ok: true });
  assert.deepEqual(p.verdict(({ put }) => put(`${P}/evals/lib/parse.js`, 'y;\n')), { ok: true });
});

test('never-runs: a mixed change, a move either way, a removal and a helper beside the tests are not', () => {
  const p = product();
  const refused = (change, why) => { const v = p.verdict(change); assert.equal(v.ok, undefined, JSON.stringify(v)); assert.match(v.why, why); };
  refused(({ put }) => { put(`${P}/evals/run.js`, 'y;\n'); put(`${P}/scripts/a.js`, 'y;\n'); }, /scripts\/a\.js/);
  // GitHub lists a renamed file by its new name only: the old one is read from git
  refused(({ git }) => git('mv', `${P}/scripts/a.js`, `${P}/evals/a.js`), /scripts\/a\.js/);
  refused(({ git }) => git('mv', `${P}/scripts/a.js`, `${P}/scripts/b.test.js`), /scripts\/a\.js/);
  refused(({ git }) => git('mv', `${P}/evals/run.js`, `${P}/scripts/run.js`), /scripts\/run\.js/);
  refused(({ git }) => { git('rm', '-q', `${P}/scripts/a.js`); fs.writeFileSync(path.join(p.dir, `${P}/evals/x.js`), 'x;\n'); }, /scripts\/a\.js/);
  refused(({ put }) => { put(`${P}/scripts/a.test.js`, 'y;\n'); put(`${P}/scripts/testing/helper.js`, 'y;\n'); }, /scripts\/testing\/helper\.js/);
  // the marketplace an install reads
  refused(({ put }) => { put(`${P}/evals/run.js`, 'y;\n'); put('.claude-plugin/marketplace.json', '{"plugins":[{"name":"app","version":"0.9.0"}]}'); }, /marketplace\.json/);
});

test('never-runs: a listed file that something shipped loads, names or links is used, at the base or at the head', () => {
  const change = ({ put }) => put(`${P}/evals/lib/parse.js`, 'y;\n');
  const used = (extra, what, by = change) => { const v = product(extra).verdict(by); assert.equal(v.ok, undefined, what); assert.match(v.why, /evals|a\.test\.js/, what); return v.why; };
  assert.match(used({ [`${P}/scripts/b.js`]: 'require("../evals/lib/parse.js");\n' }, 'required'), /evals\/lib\/parse\.js \(plugins\/app\/scripts\/b\.js/);
  used({ [`${P}/scripts/b.js`]: 'require("../evals/run.js");\n' }, 'required through another');
  used({ [`${P}/skills/x/SKILL.md`]: 'Run `node ${CLAUDE_PLUGIN_ROOT}/evals/run.js`.\n' }, 'a skill runs it');
  used({ [`${P}/hooks/hooks.json`]: '{"hooks":{"Stop":[{"hooks":[{"command":"node ${CLAUDE_PLUGIN_ROOT}/evals/run.js"}]}]}}' }, 'a hook runs it');
  used({ [`${P}/scripts/b.js`]: "const dir = path.join(ROOT, 'evals', name);\n" }, 'the folder is spelled in code');
  used({ [`${P}/.claude-plugin/plugin.json`]: '{"name":"app","version":"1.0.0","skills":"./evals/skills/"}' }, 'the manifest points there');
  used({ [`${P}/scripts/b.js`]: 'require("./a.test.js");\n' }, 'a test file a script loads', ({ put }) => put(`${P}/scripts/a.test.js`, 'y;\n'));
  used({ [`${P}/bin/app`]: '#!/bin/sh\nexec node "$ROOT/evals/run.js"\n' }, 'a program with no extension runs it');
  used({ [`${P}/bin/app`]: '#!/bin/sh\nexec node "$ROOT/scripts/a.test.js"\n' }, 'and a test file', ({ put }) => put(`${P}/scripts/a.test.js`, 'y;\n'));
  const linked = product();
  linked.git('checkout', '-q', 'main');
  fs.mkdirSync(path.join(linked.dir, P, 'skills'), { recursive: true });
  fs.symlinkSync('../evals', path.join(linked.dir, P, 'skills', 'x'));
  linked.git('add', '-A'); linked.git('commit', '-qm', 'a link');
  assert.match(linked.verdict(change).why, /skills\/x is a link/);
  // main gained the loader after the branch was cut
  const later = product();
  const head = later.branch(change);
  later.put(`${P}/scripts/b.js`, 'require("../evals/lib/parse.js");\n'); later.git('add', '-A'); later.git('commit', '-qm', 'main moved');
  assert.match(N.pluginVerdict(N.read(later.dir, 'main', head), P).why, /scripts\/b\.js/);
});

test('never-runs: what cannot be read is never taken as unused', () => {
  const p = product();
  const head = p.branch(({ put }) => put(`${P}/evals/run.js`, 'y;\n'));
  for (const [what, base, at] of [['an unknown head', 'main', 'b2c3d4e5f60718293a4b5c6d7e8f901234567890'], ['an unknown base', 'gone', head]]) {
    const v = N.pluginVerdict(N.read(p.dir, base, at), P);
    assert.equal(v.ok, undefined, what);
    assert.match(v.why, /could not be read/, what);
  }
  // a base that could not be refreshed
  p.git('remote', 'add', 'origin', path.join(p.dir, 'no-such-remote')); p.git('update-ref', 'refs/remotes/origin/main', 'main');
  assert.match(N.pluginVerdict(N.read(p.dir, 'main', head), P).why, /could not be read/);
  // nothing of this plugin changed there
  assert.equal(N.pluginVerdict({ changed: [], hidden: new Set(), used: new Map() }, P).ok, undefined);
});

// The cases an independent review got past the rule with. Each takes a product that ships `extra` and a change to one
// evaluation (or one test file): it needs a higher version, and the refusal names the file and line that says why.
const anEval = ({ put }) => put(`${P}/evals/lib/parse.js`, 'y;\n');
const aTest = ({ put }) => put(`${P}/scripts/a.test.js`, 'y;\n');
function needsVersion(change, cases) {
  for (const [file, body, line = 1] of cases) {
    const v = product({ [file]: body }).verdict(change);
    assert.equal(v.ok, undefined, `${file}: ${body}`);
    assert.ok(v.why.includes(`${file}:${line} `), `${file}: ${body}: ${v.why}`);
  }
}

test('never-runs: shipped configuration or a program that goes into the evaluations folder uses it', () => {
  needsVersion(anEval, [
    [`${P}/hooks/hooks.json`, '{\n"command": "cd ${CLAUDE_PLUGIN_ROOT}/evals && node run.js"\n}\n', 2],
    [`${P}/scripts/go.sh`, '#!/bin/sh\ncd $ROOT/evals\nnode run.js\n', 2],
    [`${P}/bin/app`, '#!/bin/sh\ncd evals && node run.js\n', 2],
    [`${P}/scripts/b.js`, 'const DIR = "Evals";\n'],
  ]);
});

test('never-runs: an instruction an agent follows uses the evaluations it names; a document for people does not', () => {
  needsVersion(anEval, [
    [`${P}/skills/x/SKILL.md`, '# x\n\nRead every file under `${CLAUDE_PLUGIN_ROOT}/evals/`.\n', 3],
    [`${P}/skills/x/SKILL.md`, 'for f in ${CLAUDE_PLUGIN_ROOT}/evals/*.js; do node $f; done\n'],
    [`${P}/skills/x/references/how.md`, 'Look in the evals folder.\n'],
    [`${P}/commands/x.md`, '!`cat ${CLAUDE_PLUGIN_ROOT}/evals/*`\n'],
    [`${P}/agents/x.md`, 'Read evals/README.md first.\n'],
    [`${P}/roles/x.md`, 'Read evals/README.md first.\n'],
  ]);
  const told = { [`${P}/README.md`]: 'Run evals/run.js; see a.test.js.\n', [`${P}/CHANGELOG.md`]: 'evals/run.js, a.test.js\n', [`${P}/docs/reference.md`]: 'evals/, *.test.js\n',
    [`${P}/evals/README.md`]: 'node evals/run.js\n', 'README.md': 'evals/\n', 'AGENTS.md': 'plugins/app/evals/\n', 'docs/how.md': 'evals/\n', [`${P}/.delivery/features.json`]: '{"anchors":["evals/**"]}\n', '.github/workflows/ci.yml': 'run: node plugins/app/evals/run.js\n' };
  assert.deepEqual(product(told).verdict((x) => { anEval(x); aTest(x); }), { ok: true });
});

test('never-runs: a test file is used by whatever loads it, however its path is put together', () => {
  needsVersion(aTest, [
    [`${P}/scripts/b.js`, "require(path.join(ROOT, 'scripts', 'a.test.js'));\n"],
    [`${P}/scripts/b.js`, "import(ROOT + '/scripts/a.test.js');\n"],
    [`${P}/scripts/b.js`, '// b\nrequire(`./a.test.js`);\n', 2],
    [`${P}/scripts/b.js`, 'require("./a.test");\n'],
    [`${P}/scripts/b.js`, 'const f = `${name}.test.js`;\n'],
    [`${P}/scripts/b.js`, 'const f = `${name}st.test.js`;\n'],
    [`${P}/hooks/hooks.json`, '{"command":"node --test scripts/*.test.js"}\n'],
    [`${P}/bin/app`, '#!/bin/sh\nfor f in "$ROOT"/scripts/*; do node "$f"; done\n', 2],
    [`${P}/scripts/b.js`, 'for (const f of fs.readdirSync(__dirname)) require(path.join(__dirname, f));\n'],
    [`${P}/scripts/b.js`, 'const DIR = path.join(__dirname, "..");\nfs.readdirSync(DIR).forEach((f) => run(f));\n', 2],
    [`${P}/scripts/b.js`, 'const all = (d) => fs.readdirSync(d).map((f) => require(d + "/" + f));\nall(__dirname);\n'],
  ]);
  // listing a folder that holds no test file, another plugin's own tests, and a method called test are no use of it
  const no = { [`${P}/roles/x.md`]: 'x\n', [`${P}/scripts/b.js`]: 'fs.readdirSync(path.join(__dirname, "..", "roles"));\nif (re.test(x) || r.test === y || h.endsWith(".test")) z();\nconst code = all.filter((e) => !e.name.endsWith(".test.js"));\n',
    'plugins/other/package.json': '{"scripts":{"test":"node --test test/*.test.js"}}\n' };
  assert.deepEqual(product(no).verdict(aTest), { ok: true });
  // a used test file is itself something that uses others
  assert.match(product({ [`${P}/scripts/b.js`]: 'require("./a.test.js");\n', [`${P}/scripts/a.test.js`]: 'require("../evals/run.js");\n' }).verdict(anEval).why, /scripts\/a\.test\.js:1 /);
});

test('never-runs: a marketplace entry that points into the evaluations uses them', () => {
  needsVersion(anEval, [['.claude-plugin/marketplace.json', '{"plugins":[\n{"name":"app","version":"1.0.0","skills":["./evals/skills"]}]}', 2]]);
});

test('never-runs: another plugin that links into the evaluations or builds a path to them uses them', () => {
  needsVersion(anEval, [['plugins/other/scripts/b.js', 'path.join(ROOT, "..", "app", "evals", "run.js");\n']]);
  needsVersion(aTest, [['plugins/other/scripts/b.js', 'glob(ROOT + "/../app/scripts/*.test.js");\n']]);
  const p = product({ 'plugins/other/skills/y/SKILL.md': 'y\n' });
  fs.symlinkSync('../../app/evals', path.join(p.dir, 'plugins/other/skills/x'));
  p.git('add', '-A'); p.git('commit', '-qm', 'a link');
  assert.match(p.verdict(anEval).why, /plugins\/other\/skills\/x is a link/);
  assert.match(p.verdict(aTest).why, /plugins\/other\/skills\/x is a link/);
});

test('never-runs: a shipped file of any size is read, and one that cannot be read counts as a use', () => {
  needsVersion(anEval, [[`${P}/scripts/big.js`, `${'// filler\n'.repeat(150000)}require("../evals/run.js");\n`, 150001]]);
  assert.match(product({ [`${P}/bin/tool`]: Buffer.from([1, 0, 2, 0, 3]) }).verdict(anEval).why, /bin\/tool cannot be read/);
  assert.deepEqual(product({ [`${P}/docs/shot.png`]: Buffer.from([1, 0, 2]), [`${P}/skills/x/shot.png`]: Buffer.from([1, 0, 2]) }).verdict(anEval), { ok: true });
});

// The real tree: a change like merged pull request 320 (one scenario and one calibration test) needs no version of
// this plugin. A shipped file that comes to name the evaluations folder, or to load the tests, fails here first.
test('never-runs: in this repository as it is, a change to evaluations and tests alone needs no higher version', (t) => {
  const root = path.join(__dirname, '..', '..', '..', '..');
  if (!fs.existsSync(path.join(root, '.git'))) return t.skip('not a checkout of the repository');
  const own = path.relative(root, path.join(__dirname, '..', '..')).split(path.sep).join('/');
  const p = product();
  p.git('rm', '-rq', '.');
  for (const f of execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)) {
    if (!fs.existsSync(path.join(root, f))) continue;
    fs.mkdirSync(path.dirname(path.join(p.dir, f)), { recursive: true });
    fs.cpSync(path.join(root, f), path.join(p.dir, f), { verbatimSymlinks: true });
  }
  p.git('add', '-A', '-f'); p.git('commit', '-qm', 'the repository');
  const add = (f) => fs.appendFileSync(path.join(p.dir, own, f), '\n');
  const verdict = (files) => N.pluginVerdict(N.read(p.dir, 'main', p.branch(() => files.forEach(add))), own);
  assert.deepEqual(verdict(['evals/calibration-roles.test.js', 'evals/scenarios/reality-checker/dry-run-pass.json']), { ok: true });
  assert.deepEqual(verdict(['scripts/merge-gate.test.js', 'scripts/lib/never-runs.test.js', 'hooks/scripts/role-gate.test.js']), { ok: true });
  assert.match(verdict(['evals/run.js', 'scripts/merge-gate.js']).why, /scripts\/merge-gate\.js/);
});

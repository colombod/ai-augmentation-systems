// scripts/lib/never-runs.test.js — what an installed copy of a plugin never uses: the evaluations and the test files,
// and nothing that a shipped file loads, names or links, whatever folder it sits in.
require('../testing/role-env.js').clearRoleEnv();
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

// This plugin's own evaluations are used by nothing it ships, so the rule above holds for it.
test('never-runs: nothing this plugin ships names its evaluations', () => {
  const root = path.join(__dirname, '..', '..');
  const named = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      const p = path.relative(root, f).split(path.sep).join('/');
      if (e.isDirectory()) { if (!['evals', '.delivery', '.superpowers', 'node_modules'].includes(p)) walk(f); continue; }
      if (N.namesEvals(p, fs.readFileSync(f, 'utf8'))) named.push(p);
    }
  })(root);
  assert.deepEqual(named, []);
});

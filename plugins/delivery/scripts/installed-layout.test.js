// scripts/installed-layout.test.js — the as-role and reality-check suites run from a copy of the plugin laid
// out as Claude Code installs it (.../plugins/cache/<marketplace>/delivery/<version>/). There __dirname names
// one version, which refine refuses or rewrites in a stored command, so a test that builds a step from it
// passes in a checkout and fails installed (delivery-plugin-planning-8wz.6: 5 such tests failed from the
// 0.43.53 cache while the checkout suite was green).
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const PLUGIN_ROOT = path.join(__dirname, '..');
const FILES = ['verify-run.test.js', 'reality-check.test.js'];
// what the cache never holds: the tracked engineering records
const SKIP = new Set(['.delivery', '.superpowers', 'node_modules', '.git']);

function installedCopy() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'installed-'));
  const dest = path.join(base, '.claude', 'plugins', 'cache', 'ai-augmentation-systems', 'delivery', '0.0.1');
  fs.cpSync(PLUGIN_ROOT, dest, { recursive: true, filter: (src) => !path.relative(PLUGIN_ROOT, src).split(path.sep).some((part) => SKIP.has(part)) });
  return { base, dest };
}

// how many cases the files declare: a copy that registers fewer has not run them, and one that registers none
// still exits 0 with a pass for the file itself, so "some pass and no fail" proves nothing
const declared = () => FILES.reduce((n, f) => n + (fs.readFileSync(path.join(PLUGIN_ROOT, 'scripts', f), 'utf8').match(/^test\(/gm) || []).length, 0);

// run the files from a copy and require that every declared case passed there
function passesFrom({ base, dest }) {
  const env = { ...process.env };
  // run as a top-level test process, not as a child reporting to this one
  delete env.NODE_TEST_CONTEXT;
  // the reporter is named: node 22 writes TAP to a pipe, node 24 (CI) writes spec, and the checks below read TAP
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...FILES.map((f) => path.join(dest, 'scripts', f))], { cwd: base, env, encoding: 'utf8', timeout: 300e3, maxBuffer: 64 * 1024 * 1024 });
  const failed = (r.stdout.match(/^not ok \d+ - .*$/gm) || []).join('\n');
  assert.equal(r.status, 0, `failed from the installed layout:\n${failed || String(r.stderr).slice(-2000)}`);
  assert.match(r.stdout, /^# fail 0$/m);
  assert.equal(Number((/^# pass (\d+)$/m.exec(r.stdout) || [])[1]), declared(), 'cases passed from the installed layout, against those declared');
}

test('8wz.6: verify-run and reality-check pass from an installed-layout copy of the plugin', () => {
  const copy = installedCopy();
  assert.ok(require('./lib/launcher.js').VERSIONED.test(copy.dest), `the copy is laid out as an install: ${copy.dest}`);
  passesFrom(copy);
});

test('8wz.6.1: a copy whose files register no tests does not pass', () => {
  const copy = installedCopy();
  for (const f of FILES) fs.writeFileSync(path.join(copy.dest, 'scripts', f), '');
  assert.ok(declared() > 0);
  assert.throws(() => passesFrom(copy), /against those declared/);
});

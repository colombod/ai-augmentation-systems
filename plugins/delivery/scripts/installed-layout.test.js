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

const { installedCopy } = require('./testing/installed-copy.js');
const FILES = ['verify-run.test.js', 'reality-check.test.js'];
test('8wz.6: verify-run and reality-check pass from an installed-layout copy of the plugin', () => {
  const { base, dest } = installedCopy();
  assert.ok(require('./lib/launcher.js').VERSIONED.test(dest), `the copy is laid out as an install: ${dest}`);
  const env = { ...process.env };
  // run as a top-level test process, not as a child reporting to this one
  delete env.NODE_TEST_CONTEXT;
  // the reporter is named: node 22 writes TAP to a pipe, node 24 (CI) writes spec, and the checks below read TAP
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...FILES.map((f) => path.join(dest, 'scripts', f))], { cwd: base, env, encoding: 'utf8', timeout: 300e3, maxBuffer: 64 * 1024 * 1024 });
  const failed = (r.stdout.match(/^not ok \d+ - .*$/gm) || []).join('\n');
  assert.equal(r.status, 0, `failed from the installed layout:\n${failed || String(r.stderr).slice(-2000)}`);
  assert.match(r.stdout, /^# fail 0$/m);
});

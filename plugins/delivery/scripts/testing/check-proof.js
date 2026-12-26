#!/usr/bin/env node
// scripts/testing/check-proof.js — check.js and the push gate proved for real, on a machine outside every seal: the
// delivery-tests workflow runs it by itself, since the suite runs inside a seal, where the isolation cannot be made.
// It makes a throwaway product with a bare origin beside it and a role folder, runs check.js once to a pass and once to a
// fail, and asks the push gate about each head. Everything it writes is in one temporary directory, removed at the end.
// Exit: 0 when each came out as it should.
require('./role-env.js').clearRoleEnv();
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const sealed = Boolean(process.env.DELIVERY_SEAL_ACTIVE);
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'check-proof-')));
process.env.XDG_STATE_HOME = path.join(base, 'state');
const FP = require('./fake-procs.js');
const SI = require('../lib/session-identity.js');
const RG = require('../../hooks/scripts/role-gate.js');

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=proof', '-c', 'user.email=proof@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

function prove() {
  const bare = path.join(base, 'product.git');
  const seed = path.join(base, 'seed');
  git(base, 'init', '-q', '--bare', '-b', 'main', bare);
  git(base, 'clone', '-q', bare, seed);
  git(seed, 'checkout', '-q', '-B', 'main');
  put(path.join(seed, 'test', 'sum.test.js'), "require('node:test')('adds', () => { require('assert').equal(require(process.cwd() + '/sum.js')(1, 2), 3); });\n");
  // outside a seal the run is shut in its clone, and what lies beside it is not there
  put(path.join(base, 'beside'), 'x');
  if (!sealed) put(path.join(seed, 'test', 'shut.test.js'), `require('node:test')('is shut in', () => { require('assert').equal(require('fs').existsSync(${JSON.stringify(path.join(base, 'beside'))}), false); });\n`);
  put(path.join(seed, 'sum.js'), 'module.exports = (a, b) => a + b;\n');
  git(seed, 'add', '-A'); git(seed, 'commit', '-qm', 'the product'); git(seed, 'push', '-q', 'origin', 'main');

  const root = path.join(base, 'plan');
  put(path.join(root, '.delivery', 'team', 'team.json'), JSON.stringify({ project: 'proof', product_url: bare, test_command: 'node --test --test-reporter=tap', roles: [{ id: 'builder', count: 2 }] }));
  put(path.join(root, '.delivery', 'team', 'hosts.json'), '{ "hosts": {} }');
  const role = path.join(base, 'proof-team', 'builder-1');
  put(path.join(role, '.delivery-role.json'), JSON.stringify({ instance: 'builder-1', role: 'builder', project_root: root, actor: 'proof@ci/builder-1' }));
  const mine = path.join(role, 'product');
  git(role, 'clone', '-q', bare, 'product');
  git(mine, 'checkout', '-qb', 'team/builder-1');

  const check = (body) => {
    put(path.join(mine, 'sum.js'), body);
    git(mine, 'commit', '-qam', 'a change');
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'check.js'), 'run', '--in', mine, '--project', root], { cwd: base, encoding: 'utf8', timeout: 90e3 });
    process.stdout.write(`${r.stdout}${r.stderr}`);
    return r.status;
  };
  const refused = () => {
    const identity = SI.identify({ procs: FP.inSession(role) });
    assert.equal(identity.kind, 'role', `the gate judges a role session: ${identity.why}`);
    const out = RG.pre({ tool_name: 'Bash', tool_input: { command: 'git push origin HEAD:team/builder-1' }, cwd: mine }, { identity });
    const why = (out && JSON.parse(out).hookSpecificOutput.permissionDecisionReason) || null;
    process.stdout.write(`gate: ${why || 'let through'}\n`);
    return why;
  };
  assert.equal(check('module.exports = (a, b) => b + a;\n'), 0, 'a good change passes');
  assert.equal(refused(), null, 'and is let through');
  assert.equal(check('module.exports = (a, b) => a - b;\n'), 1, 'a broken change fails');
  assert.match(refused() || '', /no passing test run.*adds/s, 'and is refused');
}

try { prove(); process.stdout.write('check-proof: a pass is let through, a fail is refused\n'); } finally { fs.rmSync(base, { recursive: true, force: true }); }

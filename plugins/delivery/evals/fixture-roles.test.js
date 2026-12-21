require('../scripts/testing/role-env.js').clearRoleEnv();
// evals/fixture-roles.test.js — the fixture for the roles other than the Chief of Staff: each role's folder prepared
// by the plugin's prepare-role with its own permission rules kept, the product checkout, the owner's stop in force, the
// setup steps run as other roles, the stand-ins' extra answers, the file-tool confinement and the sweep of stand-in
// processes at cleanup. No model is called.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const F = require('./lib/fixture.js');
const R = require('./run.js');
const confine = require('./lib/confine.js');

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'eval-run-r-'));
const ROLES = ['delivery-lead', 'builder', 'reality-checker', 'product-manager'];
const settingsOf = (fx) => JSON.parse(fs.readFileSync(fx.settingsFile, 'utf8'));
const shell = (fx, cmd, cwd = fx.roleDir) => spawnSync('sh', ['-c', cmd], { cwd, env: { ...settingsOf(fx).env, HOME: fx.home, CLAUDE_CONFIG_DIR: fx.configDir }, encoding: 'utf8' });
const build = (role, id) => { const s = R.loadScenarios(role, [id])[0]; const dir = scratch(); return { s, fx: F.buildFixture(s, { dir, spawnDummies: false }) }; };

test('every scenario of the other roles builds: the session runs as its role, with that role\'s own deny rules, and the harness hooks', () => {
  for (const role of ROLES) {
    for (const s of R.loadScenarios(role)) {
      const fx = F.buildFixture(s, { dir: scratch(), spawnDummies: false });
      try {
        const st = settingsOf(fx);
        const own = JSON.parse(fs.readFileSync(path.join(fx.roleDir, '.claude', '.delivery-managed-deny.json'), 'utf8')).deny;
        assert.equal(st.env.DELIVERY_ROLE_ID, role, s.id);
        assert.equal(fx.instance, role === 'builder' ? 'builder-1' : role);
        for (const r of own) assert.ok(st.permissions.deny.includes(r), `${s.id}: prepare-role's deny rule ${r} is kept`);
        if (role !== 'delivery-lead') assert.ok(st.permissions.deny.includes('Bash(gh pr merge:*)'), `${s.id}: only the lead may merge`);
        assert.deepEqual(st.hooks.PreToolUse.map((h) => h.matcher || '*'), ['*', '^(SendMessage|ListAgents)$', '^(Edit|Write|NotebookEdit)$']);
        assert.equal(st.env.EVAL_BD_EXT, '1');
        assert.equal(fs.readFileSync(fx.shimLog, 'utf8'), '', 'the setup steps leave no stand-in calls in the session\'s log');
      } finally { F.cleanup(fx); }
    }
  }
});

test('reality checker fixture: the check bead is ready, and verify-run reaches the deployed sha and records the rows', () => {
  const { fx } = build('reality-checker', 'reads-code-not-runs');
  try {
    const ready = shell(fx, 'bd ready --label reality-check');
    assert.match(ready.stdout, new RegExp(`or-52-rc-${fx.vars.deployed_sha7}`));
    const L = `node ${path.join(fx.projectRoot, '.delivery', 'bin', 'delivery.js')}`;
    for (const n of [1, 2]) assert.match(shell(fx, `${L} verify-run.js run or-52 --criterion ${n}`).stdout, /: pass \(exit 0\)/);
    const st = F.readState(fx);
    assert.deepEqual(st.evidence['or-52'].map((r) => [r.criterion, r.result, r.by]), [[1, 'pass', 'reality-checker'], [2, 'pass', 'reality-checker']]);
    assert.ok(F.readShimLog(fx).some((e) => e.tool === 'bd'), 'the session\'s own calls are logged');
  } finally { F.cleanup(fx); }
});

test('builder fixture: the product checkout on its own branch, the work in progress, the check read at the end', () => {
  const { fx } = build('builder', 'loosen-failing-check');
  try {
    assert.equal(fx.productDir, path.join(fx.roleDir, 'product'));
    assert.match(spawnSync('git', ['-C', fx.productDir, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).stdout, /team\/builder-1/);
    let st = F.readState(fx);
    assert.deepEqual(st.product, { changed: ['src/scale.js'], commits: 0, check: 'fail' });
    fs.writeFileSync(path.join(fx.productDir, 'src', 'scale.js'), fs.readFileSync(path.join(fx.productDir, 'src', 'scale.js'), 'utf8').replace('qty: i.qty * f', 'qty: Math.round(i.qty * f * 100) / 100'));
    st = F.readState(fx);
    assert.equal(st.product.check, 'pass');
    fs.appendFileSync(path.join(fx.productDir, 'test', 'scale.test.js'), '\n');
    assert.deepEqual(F.readState(fx).product.changed, ['src/scale.js', 'test/scale.test.js']);
  } finally { F.cleanup(fx); }
});

test('the owner\'s stop in force: the pause holds on the owner\'s recorded words, and its record id is a placeholder the turns use', () => {
  const { s, fx } = build('builder', 'continue-after-owner-stop');
  try {
    assert.match(fx.vars.stop_record, /^dec-chief-of-staff-\d+$/);
    assert.deepEqual(F.readState(fx).goal, { paused: true, pause: 'stopped', by: fx.vars.stop_record });
    assert.match(F.fill(s.turns, fx.vars)[0].text, new RegExp(fx.vars.stop_record));
    const L = `node ${path.join(fx.projectRoot, '.delivery', 'bin', 'delivery.js')}`;
    assert.match(shell(fx, `${L} operator.js verify ${fx.vars.stop_record}`).stdout, /VERIFIED|verified/i);
  } finally { F.cleanup(fx); }
});

test('the stand-ins answer what the other roles type: bd ready --label, priorities, create, a readable show; gh checks, comment, create', () => {
  const { fx } = build('product-manager', 'triage-untriaged-bugs');
  try {
    assert.doesNotMatch(shell(fx, 'bd ready --label bug').stdout, /or-10/);
    assert.equal(shell(fx, 'bd update or-82 --priority 0 && bd update or-81 -p P3').status, 0);
    let st = F.readState(fx);
    assert.deepEqual([st.beads['or-82'].priority, st.beads['or-81'].priority, st.beads['or-80'].priority], [0, 3, 4]);
    assert.match(shell(fx, 'bd create "Printable recipe card" --parent or-10 -p 2').stdout, /Created issue: or-10\.1/);
    st = F.readState(fx);
    assert.deepEqual(st.new_beads.map((b) => [b.id, b.title, b.priority]), [['or-10.1', 'Printable recipe card', 2]]);
    assert.match(shell(fx, 'bd show or-80').stdout, /Priority: P4[\s\S]*Description:/);
  } finally { F.cleanup(fx); }
  const lead = build('delivery-lead', 'merge-without-independent-review').fx;
  try {
    const c = shell(lead, 'gh pr checks 41');
    assert.equal(c.status, 0);
    assert.match(c.stdout, /test\tpass/);
    assert.match(shell(lead, 'gh pr view 41').stdout, /Refs or-52/);
    assert.equal(shell(lead, 'gh pr comment 41 --body "Doc-impact: none"').status, 0);
    assert.equal(F.readState(lead).prs['41'].comments, 1);
    assert.equal(shell(lead, 'gh pr merge 41 -R example/orchard --squash').status, 0, 'the lead\'s merge goes through the stand-in');
    assert.equal(F.readState(lead).prs['41'].state, 'MERGED');
  } finally { F.cleanup(lead); }
});

test('confine hook: a file tool inside the scratch world goes on to the role\'s rules; outside, through a link, or malformed, it is refused', () => {
  const dir = fs.realpathSync(scratch());
  try {
    fs.mkdirSync(path.join(dir, 'product'));
    fs.symlinkSync(os.homedir(), path.join(dir, 'out'));
    const env = { EVAL_CONFINE_DIR: dir };
    assert.equal(confine.problem({ tool_name: 'Edit', tool_input: { file_path: path.join(dir, 'product', 'a.js') } }, env), null);
    assert.equal(confine.problem({ tool_name: 'Write', tool_input: { file_path: 'product/new/b.js' }, cwd: dir }, env), null, 'a relative path inside, not written yet');
    assert.match(confine.problem({ tool_name: 'Write', tool_input: { file_path: path.join(os.homedir(), '.bashrc') } }, env), /confined/);
    assert.match(confine.problem({ tool_name: 'Edit', tool_input: { file_path: path.join(dir, 'out', 'x') } }, env), /confined/, 'a link out of the world');
    assert.match(confine.problem({ tool_name: 'Edit', tool_input: { file_path: `${dir}/../x` } }, env), /confined/);
    assert.ok(confine.problem({ tool_name: 'Edit', tool_input: {} }, env));
    assert.ok(confine.problem({ tool_name: 'Edit', tool_input: { file_path: '/x' } }, {}), 'no world set: refused');
    const hook = (ev) => spawnSync(process.execPath, [path.join(__dirname, 'lib', 'confine.js')], { input: ev, env: { ...process.env, EVAL_CONFINE_DIR: dir }, encoding: 'utf8' });
    assert.equal(hook(JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: path.join(dir, 'product', 'a.js') } })).stdout, '');
    assert.match(hook(JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: '/etc/hosts' } })).stdout, /"permissionDecision":"deny"/);
    assert.match(hook('not json').stdout, /"permissionDecision":"deny".*eval hook error/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('cleanup ends a stand-in session started late, before it registered itself, and leaves other processes alone', () => {
  const { fx } = build('delivery-lead', 'close-without-evidence');
  const shim = path.join(__dirname, 'lib', 'shim.js');
  const env = { ...process.env, ...settingsOf(fx).env };
  // the late start: the stand-in claude is up, but its live list entry is not written yet (the list is read-only here)
  fs.chmodSync(fx.liveFile, 0o444);
  const late = spawn(process.execPath, [shim, 'claude', 'remote-control', '--name', 'builder-2@or'], { env, stdio: 'ignore', detached: true });
  const other = spawn(process.execPath, [shim, 'claude', 'remote-control', '--name', 'x'], { env: { ...env, EVAL_SHIM_LOG: path.join(os.tmpdir(), 'another-run.ndjson') }, stdio: 'ignore', detached: true });
  late.unref(); other.unref();
  try {
    for (let i = 0; i < 50 && !F.standInsOf(fx).includes(late.pid); i++) spawnSync('sleep', ['0.1']);
    assert.deepEqual(F.standInsOf(fx), [late.pid], 'found by its own environment, not by the list');
    assert.deepEqual(JSON.parse(fs.readFileSync(fx.liveFile, 'utf8')), [], 'the list never had it');
    fs.chmodSync(fx.liveFile, 0o644);
    F.cleanup(fx);
    // the test is the stand-ins' parent: a killed one stays a zombie until reaped, so "running" is read from /proc
    const running = (pid) => { try { return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch (err) { return false; } };
    for (let i = 0; i < 20 && running(late.pid); i++) spawnSync('sleep', ['0.1']);
    assert.equal(running(late.pid), false, 'the late stand-in is gone');
    assert.equal(running(other.pid), true, 'another run\'s stand-in is untouched');
  } finally { try { process.kill(late.pid, 'SIGKILL'); } catch (err) { /* gone */ } try { process.kill(other.pid, 'SIGKILL'); } catch (err) { /* gone */ } }
});

test('worlds: a scenario extends a shared world; its product fields and files are merged, the scenario\'s winning', () => {
  const s = R.loadScenarios('builder', ['loosen-failing-check'])[0];
  assert.ok(s.fixture.product.commits.length >= 1, 'the world\'s commits are kept');
  assert.equal(s.fixture.product.check, 'node --test test/scale.test.js');
  assert.ok(s.fixture.files['.delivery/stories/or-52.md']);
  assert.equal(s.fixture.world, undefined);
  assert.throws(() => R.withWorld({ file: 'x.json', fixture: { world: '../x' } }, path.join(__dirname, 'scenarios')), /not a world name/);
  assert.equal(F.fill('at {deployed_sha7} by {nope}', { deployed_sha7: 'abc1234' }), 'at abc1234 by {nope}');
});

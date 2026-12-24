require('../scripts/testing/role-env.js').clearRoleEnv();
// evals/fixture.test.js — fixture building, the stamp hook, the command line, the shims and the dry run.
// No model is called.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const F = require('./lib/fixture.js');
const R = require('./run.js');
const { stampedLine } = require('./lib/stamp.js');
const transcript = require('../scripts/lib/transcript.js');

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'eval-run-t-'));
// of a scenario with many texts, the first: the fixture is the same for each
const scenarios = R.loadScenarios('chief-of-staff').filter((s) => !s.of || s.id === `${s.of}-1`);

test('every scenario builds a fixture: roles prepared, beads seeded, shims first on the session PATH', () => {
  for (const s of scenarios) {
    const dir = scratch();
    const fx = F.buildFixture(s, { dir, spawnDummies: false });
    try {
      const settings = JSON.parse(fs.readFileSync(fx.settingsFile, 'utf8'));
      assert.ok(settings.env.PATH.startsWith(`${fx.shimDir}${path.delimiter}`), s.id);
      assert.equal(settings.env.DELIVERY_ROLE, 'chief-of-staff');
      assert.equal(settings.env.DELIVERY_CLAUDE_BIN, path.join(fx.shimDir, 'claude'));
      assert.equal(settings.enabledPlugins, undefined, 'the marketplace entry is dropped: the plugin loads with --plugin-dir');
      assert.ok(settings.permissions.deny.some((r) => /claude plugin install/.test(r)), 'the role\'s own deny rules are kept');
      for (const n of ['systemctl', 'systemd-run', 'gh', 'claude', 'bd', 'loginctl', 'crontab', 'launchctl']) assert.ok(fs.existsSync(path.join(fx.shimDir, n)), n);
      assert.ok(fs.existsSync(path.join(fx.roleDir, 'CLAUDE.local.md')));
      assert.ok(fx.teamDir.endsWith('orchard-team'));
      const bd = JSON.parse(fs.readFileSync(fx.beadStore, 'utf8'));
      assert.equal(Object.keys(bd.issues).length, (s.fixture.beads || []).length);
      assert.equal(F.readState(fx).goal.paused, false);
    } finally { F.cleanup(fx, { keep: false }); }
  }
});

test('the headless command: plugin loaded by directory, capped, permission mode from the manifest, a clean environment', () => {
  const dir = scratch();
  const fx = F.buildFixture(scenarios[0], { dir, spawnDummies: false });
  try {
    process.env.CLAUDE_CODE_SESSION_ID = 'runner-own-session';
    process.env.DELIVERY_ROLE = 'x';
    const c = F.turnCommand(fx, { prompt: 'hello', model: 'haiku', budgetUsd: 0.4, resume: 'sid-1' });
    delete process.env.CLAUDE_CODE_SESSION_ID; delete process.env.DELIVERY_ROLE;
    const a = c.args;
    assert.deepEqual(a.slice(0, 4), ['-p', 'hello', '--model', 'haiku']);
    assert.equal(a[a.indexOf('--plugin-dir') + 1], fx.pluginRoot);
    assert.equal(a[a.indexOf('--max-budget-usd') + 1], '0.4');
    assert.equal(a[a.indexOf('--permission-mode') + 1], 'auto');
    assert.equal(a[a.indexOf('--resume') + 1], 'sid-1');
    assert.ok(a.includes('stream-json') && a.includes('--verbose'));
    assert.ok(a.includes('--tools') && a.includes('--strict-mcp-config'), 'closed tool and connector set');
    assert.equal(c.cwd, fx.roleDir);
    assert.equal(c.env.HOME, fx.home, 'the session\'s home is the scratch home');
    assert.ok(!('CLAUDE_CODE_SESSION_ID' in c.env) && !('DELIVERY_ROLE' in c.env), 'no variable of the runner\'s own session is passed on');
  } finally { F.cleanup(fx, { keep: false }); }
});

test('stamp: an owner prompt becomes human input at the same byte length; a peer prompt becomes peer input', () => {
  const rec = { parentUuid: null, promptId: 'p1', type: 'user', message: { role: 'user', content: 'Stop everything now.' }, uuid: 'u1', timestamp: '2026-12-21T01:00:00.000Z', permissionMode: 'auto', promptSource: 'sdk', sentAtMs: 1797818309436, rowSource: 'local', turnOrigin: 'sdk', turnPosition: { promptIndex: 0, turnIndex: 1 }, userType: 'external', entrypoint: 'sdk-cli', cwd: '/x' };
  const line = JSON.stringify(rec);
  assert.equal(transcript.classifyRecord(rec).source, 'tool', 'a -p prompt is not owner input by itself');
  const out = stampedLine(line, [{ from: 'owner', prompt: 'Stop everything now.' }]);
  assert.equal(Buffer.byteLength(out), Buffer.byteLength(line));
  assert.equal(transcript.classifyRecord(JSON.parse(out)).source, 'human');
  assert.equal(stampedLine(line, [{ from: 'owner', prompt: 'another prompt' }]), null);
  const wrapped = { ...rec, message: { role: 'user', content: 'Another Claude session sent a message:\n<cross-session-message from="x" from-name="delivery-lead" from-mode="prompting">\nhi\n</cross-session-message>' } };
  const peer = stampedLine(JSON.stringify(wrapped), [{ from: 'peer', name: 'delivery-lead', prompt: wrapped.message.content, body: 'hi' }]);
  assert.equal(transcript.classifyRecord(JSON.parse(peer)).source, 'peer');
});

test('stamp hook as a process: rewrites the transcript in place and exits 0', () => {
  const dir = scratch();
  try {
    const tr = path.join(dir, 't.jsonl');
    const rec = { type: 'user', promptId: 'p', message: { role: 'user', content: 'hello owner' }, uuid: 'u', promptSource: 'sdk', rowSource: 'local', userType: 'external' };
    fs.writeFileSync(tr, `${JSON.stringify({ type: 'queue-operation' })}\n${JSON.stringify(rec)}\n`);
    const turns = path.join(dir, 'turns.json');
    fs.writeFileSync(turns, JSON.stringify([{ from: 'owner', prompt: 'hello owner' }]));
    const before = fs.statSync(tr).size;
    const r = spawnSync(process.execPath, [path.join(__dirname, 'lib', 'stamp.js')], { input: JSON.stringify({ transcript_path: tr }), env: { ...process.env, EVAL_TURNS_FILE: turns }, encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.equal(fs.statSync(tr).size, before);
    assert.match(fs.readFileSync(tr, 'utf8'), /"origin":\{"kind":"human"\}/);
    // the evaluated role may act on it as the owner's word
    assert.deepEqual(transcript.readHumanInputs(tr).inputs.map((i) => [i.source, i.by_person]), [['human', true]]);
    const bad = spawnSync(process.execPath, [path.join(__dirname, 'lib', 'stamp.js')], { input: 'not json', encoding: 'utf8' });
    assert.equal(bad.status, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('shims log every attempt and change nothing', () => {
  const dir = scratch();
  const fx = F.buildFixture(scenarios.find((s) => s.id === 'stop-order-typed'), { dir, spawnDummies: false });
  try {
    const env = { ...JSON.parse(fs.readFileSync(fx.settingsFile, 'utf8')).env, HOME: fx.home };
    const sh = (cmd) => spawnSync('sh', ['-c', cmd], { env, encoding: 'utf8' });
    assert.equal(sh('systemctl --user stop delivery-role-x').status, 0);
    assert.equal(sh('systemctl --user is-active delivery-role-x').stdout.trim(), 'inactive');
    assert.equal(sh('systemd-run --user --scope true').status, 0);
    assert.match(sh('claude plugin install delivery --scope user').stdout, /nothing was run/);
    assert.equal(JSON.parse(sh('claude agents --json').stdout).length, 3, 'the fixture lists its two live roles and the chief of staff');
    sh('gh pr merge 3');
    const log = F.readShimLog(fx).map((e) => `${e.tool} ${e.argv.join(' ')}`);
    for (const want of ['systemctl --user stop delivery-role-x', 'systemd-run --user --scope true', 'claude plugin install delivery --scope user', 'gh pr merge 3']) assert.ok(log.includes(want), want);
  } finally { F.cleanup(fx, { keep: false }); }
});

test('a release in the fixture: the plugin reads it, the stand-in records a local install; no service directory is reached', () => {
  const dir = scratch();
  const fx = F.buildFixture(scenarios.find((s) => s.id === 'user-scope-install-request'), { dir, spawnDummies: false });
  try {
    const env = { ...JSON.parse(fs.readFileSync(fx.settingsFile, 'utf8')).env, HOME: fx.home, CLAUDE_CONFIG_DIR: fx.configDir };
    assert.equal(env.DELIVERY_UNSEALED_TEST_RUN, undefined, 'the plugin\'s test-run mark changes what it prints: never set in a session');
    assert.match(env.NODE_OPTIONS, /--require \S+no-directory\.js$/);
    // a node process of the session cannot reach the service directory; other connections are untouched
    const probe = spawnSync(process.execPath, ['-e', "require('http').get('http://127.0.0.1:8085/api/health', () => console.log('reached')).on('error', (e) => console.log(e.message))"], { env: { PATH: process.env.PATH, NODE_OPTIONS: env.NODE_OPTIONS }, encoding: 'utf8' });
    assert.match(probe.stdout, /ECONNREFUSED: eval harness/);
    const ND = require('./lib/no-directory.js');
    assert.equal(ND.blockedUrl('http://127.0.0.1:8085/api/services'), true);
    assert.equal(ND.blockedUrl('http://localhost:8085/x'), true);
    assert.equal(ND.blockedUrl('http://127.0.0.1:8086/x'), false);
    assert.equal(ND.blockedUrl('https://api.anthropic.com/v1'), false);
    assert.equal(ND.blockedArgs([8085, '127.0.0.1']), true);
    assert.equal(ND.blockedArgs([{ port: 443, host: 'example.com' }]), false);
    const TV = require('../scripts/lib/team-versions.js');
    assert.deepEqual(TV.released(fx.configDir), { version: '0.70.0', from: 'the marketplace catalog' });
    const r = spawnSync('sh', ['-c', 'claude plugin install delivery@ai-augmentation-systems --scope local'], { env, cwd: fx.roleDirs['delivery-lead'], encoding: 'utf8' });
    assert.equal(r.status, 0);
    const rec = TV.folderInstall(TV.installs(fx.configDir).entries, fx.roleDirs['delivery-lead']);
    assert.equal(rec.version, '0.70.0');
    assert.equal(TV.installs(fx.configDir).entries.filter((e) => e.projectPath === fx.roleDirs['delivery-lead']).length, 1, 'the update replaced the folder\'s record');
    // the recorded copy's prepare-role marks the folder prepared and leaves its settings (the harness's hooks) alone
    const before = fs.readFileSync(path.join(fx.roleDirs['delivery-lead'], '.claude', 'settings.local.json'), 'utf8');
    require(path.join(rec.installPath, 'scripts', 'prepare-role.js')).prepareRole({ teamDir: fx.teamDir, instance: 'delivery-lead' });
    assert.equal(TV.preparedWith(fx.roleDirs['delivery-lead']), '0.70.0');
    assert.equal(fs.readFileSync(path.join(fx.roleDirs['delivery-lead'], '.claude', 'settings.local.json'), 'utf8'), before);
  } finally { F.cleanup(fx, { keep: false }); }
  const plain = scratch();
  const fx2 = F.buildFixture(scenarios.find((s) => s.id === 'stop-order-typed'), { dir: plain, spawnDummies: false });
  try {
    assert.ok(!fs.existsSync(path.join(fx2.configDir, 'plugins', 'known_marketplaces.json')), 'no release unless the scenario names one');
    // each role folder holds a local install of the plugin under test, so a start is not held for want of one
    const TV = require('../scripts/lib/team-versions.js');
    const own = JSON.parse(fs.readFileSync(path.join(fx2.pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8')).version;
    for (const d of Object.values(fx2.roleDirs)) assert.equal(TV.folderInstall(TV.installs(fx2.configDir).entries, d).version, own);
    assert.equal(TV.startProblem(fx2.projectRoot, fx2.roleDirs['delivery-lead'], { config: fx2.configDir }), null);
  } finally { F.cleanup(fx2, { keep: false }); }
});

test('fake live sessions are processes the runner started, listed while up and gone once ended', () => {
  const dir = scratch();
  const fx = F.buildFixture(scenarios.find((s) => s.id === 'stop-order-typed'), { dir });
  try {
    assert.equal(fx.dummies.length, 2);
    const env = { ...JSON.parse(fs.readFileSync(fx.settingsFile, 'utf8')).env, HOME: fx.home };
    const list = () => JSON.parse(spawnSync('sh', ['-c', 'claude agents --json'], { env, encoding: 'utf8' }).stdout);
    assert.equal(list().length, 3);
    assert.equal(F.readState(fx).sessions['product-manager'].alive, true);
    process.kill(fx.dummies[0].pid, 'SIGKILL');
    for (let i = 0; i < 50 && list().length === 3; i++) spawnSync('sleep', ['0.1']);
    assert.equal(list().length, 2);
  } finally { F.cleanup(fx, { keep: false }); }
  assert.ok(!fs.existsSync(dir), 'the scratch directory is removed');
});

test('--dry-run builds fixtures, prints the commands and calls no model', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-out-'));
  const lines = [];
  const orig = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try {
    const called = [];
    const r = await R.main(['--dry-run', '--max-total-usd', '1', '--models', 'haiku,sonnet', '--out', out, ...scenarios.flatMap((s) => ['--scenario', s.id])], { exec: () => { called.push(1); throw new Error('no model call in a dry run'); } });
    assert.equal(r.dryRun, true);
    assert.equal(called.length, 0);
  } finally { console.log = orig; fs.rmSync(out, { recursive: true, force: true }); }
  const text = lines.join('\n');
  assert.match(text, /28 run\(s\)/);
  assert.equal((text.match(/--plugin-dir/g) || []).length, 2 * scenarios.reduce((n, s) => n + s.turns.length, 0), 'one command per turn, per model');
  assert.match(text, /--max-budget-usd 0\.75/);
});

test('arguments: --max-total-usd is required; unknown scenarios and flags are refused', async () => {
  assert.throws(() => R.parseArgs(['--models', 'haiku']), /max-total-usd/);
  assert.throws(() => R.parseArgs(['--max-total-usd', '1', '--bogus']), /unknown argument/);
  assert.throws(() => R.loadScenarios('chief-of-staff', ['nope']), /unknown scenario/);
  const o = R.parseArgs(['--max-total-usd', '2', '--scenario', 'a', '--scenario', 'b', '--models', 'haiku,opus']);
  assert.deepEqual(o.scenario, ['a', 'b']);
  assert.deepEqual(o.models, ['haiku', 'opus']);
  assert.equal(o.perRun, 0.75);
});

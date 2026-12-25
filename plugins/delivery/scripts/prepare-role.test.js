// scripts/prepare-role.test.js — run with: node --test scripts/prepare-role.test.js
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { prepareRole } = require('./prepare-role.js');

const PLUGIN_ROOT = path.join(__dirname, '..');
const TEMPLATES = path.join(PLUGIN_ROOT, 'templates');
// the full manifest the tests run against (templates/ holds the minimal one users start from)
const FP = require('./testing/fake-procs.js');
const MANIFEST_FIXTURE = path.join(__dirname, 'testing', 'manifest');

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
}

function scratchProjectRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-project-'));
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 't@t');
  git(root, 'config', 'user.name', 't');
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  fs.copyFileSync(path.join(MANIFEST_FIXTURE, 'team.json'), path.join(root, '.delivery', 'team', 'team.json'));
  fs.copyFileSync(path.join(MANIFEST_FIXTURE, 'hosts.json'), path.join(root, '.delivery', 'team', 'hosts.json'));
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
  return root;
}

function scratchProductRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-product-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@t');
  git(root, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(root, 'README.md'), 'product\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
  return root;
}

test('prepareRole creates a thinking role directory without a product worktree', () => {
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const { roleDir } = prepareRole({ projectRoot, instance: 'chief-of-staff', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  assert.equal(roleDir, path.join(teamDir, 'chief-of-staff'));
  assert.ok(fs.existsSync(path.join(roleDir, 'project', '.delivery', 'team', 'team.json')));
  assert.ok(!fs.existsSync(path.join(roleDir, 'product')));
  const settings = JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8'));
  assert.equal(settings.model, 'opus');
  assert.equal(settings.env.DELIVERY_ROLE, 'chief-of-staff');
  assert.equal(settings.env.DELIVERY_HOST, 'pc');
  assert.equal(settings.env.BEADS_ACTOR, 'tester@pc/chief-of-staff');
  assert.equal(settings.env.DELIVERY_PROJECT_ROOT, projectRoot);
  assert.equal(settings.env.DELIVERY_ROLE_DIR, roleDir);
  const brief = fs.readFileSync(path.join(roleDir, 'CLAUDE.local.md'), 'utf8');
  assert.ok(brief.startsWith('# Role: chief-of-staff (chief-of-staff) on example'));
  // the rendered rules carry the record rule (12), never the old relay-refusing sentence
  assert.ok(brief.includes('12. **Operator decisions are records, never relays.**'));
  // C2: the role session's Bash has no CLAUDE_PLUGIN_ROOT, so the brief names the project's launcher
  // (8wz.1: a versioned plugin path breaks at the next install), written beside it and never committed
  const L = require('./lib/launcher.js');
  assert.ok(!brief.includes('${CLAUDE_PLUGIN_ROOT}'));
  assert.ok(brief.includes(`${L.launcherCommand(projectRoot, 'operator.js')} verify <id>`));
  assert.equal(L.resolveLauncher(projectRoot, PLUGIN_ROOT), path.resolve(PLUGIN_ROOT));
  assert.equal(fs.readFileSync(path.join(projectRoot, '.delivery', 'bin', '.gitignore'), 'utf8'), '*\n');
  assert.ok(!brief.includes("passes as the operator's word"));
  assert.ok(brief.includes("### The operator's time is yours to protect"));
  const marker = JSON.parse(fs.readFileSync(path.join(roleDir, '.delivery-role.json'), 'utf8'));
  assert.equal(marker.instance, 'chief-of-staff');
  assert.equal(marker.role, 'chief-of-staff');
  assert.equal(marker.project_root, projectRoot);
});

test('prepareRole creates a product worktree for a builder on branch team/<instance>', () => {
  const projectRoot = scratchProjectRepo();
  const productRepo = scratchProductRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const { roleDir } = prepareRole({ projectRoot, instance: 'builder-2', teamDir, pluginRoot: PLUGIN_ROOT, productRepo, user: 'tester' });
  assert.ok(fs.existsSync(path.join(roleDir, 'product', 'README.md')));
  assert.equal(git(path.join(roleDir, 'product'), 'branch', '--show-current').trim(), 'team/builder-2');
  assert.equal(JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8')).env.BEADS_ACTOR, 'tester@pc/builder-2');
  assert.equal(JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8')).env.DELIVERY_RUNNER, 'superpowers');
});

test('prepareRole gives the Delivery Manager a detached product checkout at the default branch, and says so without a product', () => {
  const projectRoot = scratchProjectRepo();
  const remote = scratchProductRepo();
  const productRepo = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'prep-clone-')), 'product');
  git(os.tmpdir(), 'clone', '-q', remote, productRepo);
  // the remote has moved since the clone: the checkout is at what the remote has now
  fs.writeFileSync(path.join(remote, 'LATER.md'), 'later\n'); git(remote, 'add', '-A'); git(remote, 'commit', '-q', '-m', 'later');
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const { roleDir } = prepareRole({ projectRoot, instance: 'delivery-lead', teamDir, pluginRoot: PLUGIN_ROOT, productRepo, user: 'tester' });
  assert.ok(fs.existsSync(path.join(roleDir, 'product', 'LATER.md')));
  assert.equal(git(path.join(roleDir, 'product'), 'branch', '--show-current').trim(), '', 'no branch of its own');
  // a local product with no remote gets none: it would only go stale; an empty one is said, not fatal
  const local = prepareRole({ projectRoot, instance: 'delivery-lead', teamDir: fs.mkdtempSync(path.join(os.tmpdir(), 'team-')), pluginRoot: PLUGIN_ROOT, productRepo: scratchProductRepo(), user: 'tester' });
  assert.ok(!fs.existsSync(path.join(local.roleDir, 'product')));
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-empty-'));
  git(empty, 'init', '-q'); git(empty, 'remote', 'add', 'origin', remote + '-none');
  const none = prepareRole({ projectRoot, instance: 'delivery-lead', teamDir: fs.mkdtempSync(path.join(os.tmpdir(), 'team-')), pluginRoot: PLUGIN_ROOT, productRepo: empty, user: 'tester' });
  assert.ok(none.files.some((f) => /^warning: no product checkout for the Delivery Manager \(/.test(f)), none.files.join('\n'));
  const bare = prepareRole({ projectRoot, instance: 'delivery-lead', teamDir: fs.mkdtempSync(path.join(os.tmpdir(), 'team-')), pluginRoot: PLUGIN_ROOT, user: 'tester' });
  assert.ok(bare.files.some((f) => /no product checkout for the Delivery Manager/.test(f)), bare.files.join('\n'));
});

test('decision-record: a role prepared with no --user is not named after the login, which is committed with its records', () => {
  const projectRoot = scratchProjectRepo();
  const made = prepareRole({ projectRoot, instance: 'chief-of-staff', teamDir: fs.mkdtempSync(path.join(os.tmpdir(), 'team-')), pluginRoot: PLUGIN_ROOT });
  assert.match(JSON.parse(fs.readFileSync(path.join(made.roleDir, '.delivery-role.json'), 'utf8')).actor, /^dev@[\w-]+\/chief-of-staff$/);
});

test('prepareRole is idempotent: second run rewrites settings and brief, keeps the clone', () => {
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  prepareRole({ projectRoot, instance: 'staffing', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  fs.writeFileSync(path.join(teamDir, 'staffing', 'project', 'keep.txt'), 'x');
  const second = prepareRole({ projectRoot, instance: 'staffing', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  assert.ok(fs.existsSync(path.join(second.roleDir, 'project', 'keep.txt')));
  assert.ok(fs.existsSync(path.join(second.roleDir, 'CLAUDE.local.md')));
});

test('prepareRole refuses an instance that is not in the manifest', () => {
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  assert.throws(() => prepareRole({ projectRoot, instance: 'wizard', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' }), /unknown instance "wizard"/);
});

test('a shared folder the roles push into gets the push hook at every preparation, one with a remote does not', () => {
  const root = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const hook = path.join(root, '.git', 'hooks', 'push-to-checkout');
  const prepare = () => prepareRole({ projectRoot: root, instance: 'builder-1', teamDir, pluginRoot: PLUGIN_ROOT, refresh: fs.existsSync(path.join(teamDir, 'builder-1')) });
  prepare();
  assert.ok(fs.existsSync(hook));
  fs.rmSync(hook); // a project set up before it, at its next upgrade
  assert.deepEqual(prepare().files.filter((f) => /push/.test(f)), []);
  assert.ok(fs.existsSync(hook));
  fs.writeFileSync(hook, '#!/bin/sh\n');
  assert.match(prepare().files.join('\n'), /warning: .*push-to-checkout is not the plugin's/);
  fs.rmSync(hook);
  git(root, 'remote', 'add', 'origin', 'https://example.invalid/proj.git');
  prepare();
  assert.ok(!fs.existsSync(hook));
});

test('prepareRole rewrites origin to the project remote, or keeps the local path when there is none', () => {
  const withRemote = scratchProjectRepo();
  git(withRemote, 'remote', 'add', 'origin', 'https://example.invalid/proj.git');
  const teamA = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const a = prepareRole({ projectRoot: withRemote, instance: 'staffing', teamDir: teamA, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  assert.equal(git(path.join(a.roleDir, 'project'), 'remote', 'get-url', 'origin').trim(), 'https://example.invalid/proj.git');
  const noRemote = scratchProjectRepo();
  const teamB = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const b = prepareRole({ projectRoot: noRemote, instance: 'staffing', teamDir: teamB, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  assert.equal(git(path.join(b.roleDir, 'project'), 'remote', 'get-url', 'origin').trim(), noRemote);
});

test('prepareRole merges settings, keeps foreign keys, sets DELIVERY_MODE and enabledPlugins, the team\'s permission mode as default', () => {
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const { roleDir } = prepareRole({ projectRoot, instance: 'chief-of-staff', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  const file = path.join(roleDir, '.claude', 'settings.local.json');
  const first = JSON.parse(fs.readFileSync(file, 'utf8'));
  // I5: the lane's own commands are pre-allowed (no permission prompt only the operator can clear)
  assert.ok(first.permissions.allow.includes('Bash(bd ready:*)'));
  assert.ok(first.permissions.allow.includes(`Bash(node ${path.join(PLUGIN_ROOT, 'scripts', 'operator.js')} record:*)`));
  assert.ok(!first.permissions.allow.some((r) => /Bash\(git push|Bash\(\*/.test(r)), 'nothing outside the chief of staff lane');
  assert.equal(first.env.DELIVERY_MODE, 'delegate');
  assert.equal(first.enabledPlugins['delivery@ai-augmentation-systems'], true);
  const generated = first.permissions.allow.slice();
  first.permissions = { allow: ['Bash(ls)'], defaultMode: 'auto' };
  first.model = 'haiku';
  fs.writeFileSync(file, JSON.stringify(first));
  prepareRole({ projectRoot, instance: 'chief-of-staff', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  const second = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(second.permissions.allow[0], 'Bash(ls)', 'a user rule is kept');
  assert.deepEqual(second.permissions.allow.slice(1).sort(), generated.sort());
  assert.equal(second.permissions.defaultMode, 'auto', 'the team\'s mode (auto when team.json names none), never a leftover');
  assert.equal(second.model, 'opus');
  assert.equal(second.enabledPlugins['delivery@ai-augmentation-systems'], true);
});

test('prepareRole tolerates invalid settings JSON, writes actor into the marker and a roster gitignore', () => {
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const { roleDir } = prepareRole({ projectRoot, instance: 'staffing', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  fs.writeFileSync(path.join(roleDir, '.claude', 'settings.local.json'), '{ nope');
  const again = prepareRole({ projectRoot, instance: 'staffing', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  assert.ok(again.files.some((f) => f.startsWith('warning:') && f.includes('not valid JSON')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(roleDir, '.delivery-role.json'), 'utf8')).actor, 'tester@pc/staffing');
  const ignore = path.join(projectRoot, '.delivery', 'team', '.gitignore');
  assert.equal(fs.readFileSync(ignore, 'utf8'), 'roster.json\nroster.json.*\n');
  fs.writeFileSync(ignore, 'custom\n');
  prepareRole({ projectRoot, instance: 'staffing', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  assert.equal(fs.readFileSync(ignore, 'utf8'), 'custom\n');
});

// Copilot on #112: re-preparing without --user keeps the saved actor; an explicit --user changes it
test('prepareRole keeps the role\'s saved actor when no user is given', () => {
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const { roleDir } = prepareRole({ projectRoot, instance: 'staffing', teamDir, pluginRoot: PLUGIN_ROOT, user: 'alice' });
  const actor = () => JSON.parse(fs.readFileSync(path.join(roleDir, '.delivery-role.json'), 'utf8')).actor;
  prepareRole({ projectRoot, instance: 'staffing', teamDir, pluginRoot: PLUGIN_ROOT });
  assert.equal(actor(), 'alice@pc/staffing');
  assert.equal(JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8')).env.BEADS_ACTOR, 'alice@pc/staffing');
  prepareRole({ projectRoot, instance: 'staffing', teamDir, pluginRoot: PLUGIN_ROOT, user: 'bob' });
  assert.equal(actor(), 'bob@pc/staffing');
});

test('prepareRole warns when a code-touching role has no product repo', () => {
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const { files } = prepareRole({ projectRoot, instance: 'builder-1', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  assert.ok(files.includes('warning: no product worktree (pass --product-repo)'));
});

test('C: prepareRole writes BEADS_DIR when the project has .beads, never overwriting a user value', () => {
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  let { roleDir } = prepareRole({ projectRoot, instance: 'delivery-lead', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  const read = () => JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8'));
  assert.equal(read().env.BEADS_DIR, undefined);
  fs.mkdirSync(path.join(projectRoot, '.beads'));
  ({ roleDir } = prepareRole({ projectRoot, instance: 'delivery-lead', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' }));
  assert.equal(read().env.BEADS_DIR, path.join(projectRoot, '.beads'));
  const s = read();
  s.env.BEADS_DIR = '/custom/beads';
  fs.writeFileSync(path.join(roleDir, '.claude', 'settings.local.json'), JSON.stringify(s));
  prepareRole({ projectRoot, instance: 'delivery-lead', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  assert.equal(read().env.BEADS_DIR, '/custom/beads');
});

test('C: a BEADS_DIR prepare-role wrote earlier is refreshed when the project moves; a user value never is', () => {
  const projectRoot = scratchProjectRepo();
  fs.mkdirSync(path.join(projectRoot, '.beads'));
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const prep = (root) => prepareRole({ projectRoot: root, instance: 'delivery-lead', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  const { roleDir } = prep(projectRoot);
  const settingsFile = path.join(roleDir, '.claude', 'settings.local.json');
  const marker = () => JSON.parse(fs.readFileSync(path.join(roleDir, '.delivery-role.json'), 'utf8'));
  const read = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  assert.equal(marker().beads_dir_written, path.join(projectRoot, '.beads'));
  // The project directory moves: the value prepare-role wrote is stale and is refreshed.
  const moved = `${projectRoot}-moved`;
  fs.renameSync(projectRoot, moved);
  prep(moved);
  assert.equal(read().env.BEADS_DIR, path.join(moved, '.beads'));
  assert.equal(marker().beads_dir_written, path.join(moved, '.beads'));
  // A value the user set is left alone, and is not recorded as ours.
  const s = read();
  s.env.BEADS_DIR = '/custom/beads';
  fs.writeFileSync(settingsFile, JSON.stringify(s));
  prep(moved);
  assert.equal(read().env.BEADS_DIR, '/custom/beads');
  assert.equal(marker().beads_dir_written, undefined);
  // And once the marker no longer remembers a write, a later run does not claim the user's value either.
  fs.renameSync(moved, projectRoot);
  prep(projectRoot);
  assert.equal(read().env.BEADS_DIR, '/custom/beads');
});

test('I5: an unrestricted (any) lane gets no pre-allowed commands', () => {
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const { roleDir } = prepareRole({ projectRoot, instance: 'builder-1', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  const settings = JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8'));
  assert.equal(settings.permissions.allow, undefined);
});

test('hardening a/b: native deny rules per role, idempotent, keeping the user\'s own rules', () => {
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const ASK = ['AskUserQuestion', 'PushNotification', 'SendUserFile'];
  const settingsOf = (instance) => {
    const { roleDir } = prepareRole({ projectRoot, instance, teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
    return { roleDir, s: JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8')) };
  };
  const denyAll = (instance) => ((settingsOf(instance).s.permissions || {}).deny || []).slice().sort();
  // operator-facing roles may ask; the chief of staff has no git push in its lane; only the delivery
  // lead merges, so every other role gets the gh pr merge backstop
  // (by either command form; the role gate's hook reads the command itself)
  const M = 'Bash(gh pr merge:*)';
  const MR = 'Bash(gh api *pulls/*/merge*)';
  // no role here has a reach lane: browser, desktop and computer-use servers are denied to all (R-05)
  const R = require('./prepare-role.js').REACH_DENY;
  assert.deepEqual(R, ['mcp__Claude_Browser', 'mcp__claude-in-chrome', 'mcp__computer-use', 'mcp__Claude_Code_iOS_Simulator', 'mcp__playwright', 'mcp__chrome-devtools', 'mcp__puppeteer']);
  const PD = [...require('./prepare-role.js').PLUGIN_SCOPE_DENY, ...require('./prepare-role.js').DETACH_DENY, ...require('./prepare-role.js').CONTAINER_DENY, ...require('./prepare-role.js').MARKER_DENY];
  const deny = (instance) => denyAll(instance).filter((r) => !R.includes(r) && !PD.includes(r));
  for (const i of ['chief-of-staff', 'product-manager', 'delivery-lead', 'builder-1']) assert.deepEqual(denyAll(i).filter((r) => R.includes(r)), R.slice().sort(), i);
  assert.deepEqual(deny('chief-of-staff'), ['Bash(curl:*)', M, MR, 'Bash(git push:*)', 'Bash(rm:*)', 'Bash(sudo:*)', 'Bash(wget:*)'].sort());
  // the product manager, delivery lead and staffing push plan documents (git-write-project)
  assert.deepEqual(deny('product-manager'), ['Bash(curl:*)', M, MR, 'Bash(rm:*)', 'Bash(sudo:*)', 'Bash(wget:*)'].sort());
  assert.deepEqual(deny('delivery-lead'), [...ASK, 'Bash(curl:*)', 'Bash(rm:*)', 'Bash(sudo:*)', 'Bash(wget:*)'].sort());
  assert.ok(settingsOf('delivery-lead').s.permissions.allow.includes(M), 'the delivery lead merges without a prompt');
  assert.deepEqual(deny('staffing'), [...ASK, 'Bash(curl:*)', M, MR, 'Bash(rm:*)', 'Bash(sudo:*)', 'Bash(wget:*)'].sort());
  assert.deepEqual(deny('progress-observer'), [...ASK, 'Bash(curl:*)', M, MR, 'Bash(git push:*)', 'Bash(rm:*)', 'Bash(sudo:*)', 'Bash(wget:*)'].sort());
  // workers (lane any) keep their commands but never address the operator and never merge
  assert.deepEqual(deny('builder-1'), [...ASK, M, MR].sort());
  assert.deepEqual(deny('spike-researcher'), [...ASK, M, MR].sort());
  // idempotent; a user's own deny rule is kept, even one the plugin also manages; a rule the plugin
  // added earlier (listed in its sidecar) is taken out once the role no longer needs it
  const { roleDir, s } = settingsOf('chief-of-staff');
  s.permissions.deny = [...s.permissions.deny, 'Bash(npm publish:*)', 'AskUserQuestion', 'PushNotification'];
  fs.writeFileSync(path.join(roleDir, '.claude', 'settings.local.json'), JSON.stringify(s));
  const sidecar = path.join(roleDir, '.claude', '.delivery-managed-deny.json');
  fs.writeFileSync(sidecar, JSON.stringify({ deny: [...JSON.parse(fs.readFileSync(sidecar, 'utf8')).deny, 'PushNotification'] }));
  const again = deny('chief-of-staff');
  assert.ok(again.includes('Bash(npm publish:*)'));
  assert.ok(again.includes('AskUserQuestion'), 'a deny the user wrote is never removed');
  assert.ok(!again.includes('PushNotification'), 'the chief of staff may notify: the plugin-added deny is removed');
  assert.deepEqual(deny('chief-of-staff'), again);
});

test('the role gate is registered in the folder\'s own settings, beside the user\'s hooks, and its stub is there', () => {
  const RH = require('./lib/role-hook.js');
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const go = (instance) => prepareRole({ projectRoot, instance, teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  const { roleDir } = go('builder-1');
  const file = path.join(roleDir, '.claude', 'settings.local.json');
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(read().hooks, RH.entries(projectRoot));
  assert.ok(fs.existsSync(read().hooks.PreToolUse[0].hooks[0].args[0]), 'the file the settings name is there');
  // a folder an older version prepared has no hooks key: the next prepare adds them, and keeps the user's own
  const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: './mine.sh' }] };
  fs.writeFileSync(file, JSON.stringify({ ...read(), hooks: { PreToolUse: [mine] } }));
  go('builder-1');
  go('builder-1');
  assert.deepEqual(read().hooks.PreToolUse, [mine, ...RH.entries(projectRoot).PreToolUse]);
  assert.equal(read().hooks.Stop.length, 1);
  // a hooks value the entries cannot stand beside: left as it is, and the file and what to do are said
  const good = read();
  fs.writeFileSync(file, JSON.stringify({ ...good, hooks: { Stop: 'mine' } }));
  const odd = go('builder-1').files.join('\n');
  assert.match(odd, /warning: the role gate is not registered: "hooks\.Stop" in \.claude\/settings\.local\.json is not a list; correct or delete it, then prepare the folder again/);
  assert.deepEqual(read().hooks, { Stop: 'mine' });
  fs.writeFileSync(file, JSON.stringify(good));
  // a stub that cannot be written: the folder is prepared without the gate, and says so
  fs.rmSync(path.join(projectRoot, '.delivery', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(projectRoot, '.delivery', 'bin'), '');
  const r = go('builder-1');
  assert.ok(r.files.some((x) => /^warning: the role gate is not registered: cannot write/.test(x)), r.files.join('\n'));
  assert.deepEqual(read().hooks, { PreToolUse: [mine] });
});

test('A5: a builder gets DELIVERY_LARGE_MODEL from its manifest large_model (default opus); a manager does not', () => {
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const envOf = (instance) => JSON.parse(fs.readFileSync(path.join(prepareRole({ projectRoot, instance, teamDir, pluginRoot: PLUGIN_ROOT, user: 't' }).roleDir, '.claude', 'settings.local.json'), 'utf8')).env;
  assert.equal(envOf('builder-1').DELIVERY_LARGE_MODEL, 'opus');
  assert.equal(envOf('chief-of-staff').DELIVERY_LARGE_MODEL, undefined);
  const file = path.join(projectRoot, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(file, 'utf8'));
  team.roles.find((r) => r.id === 'builder').large_model = 'opus';
  fs.writeFileSync(file, JSON.stringify(team));
  assert.equal(envOf('builder-1').DELIVERY_LARGE_MODEL, 'opus');
});

test('ruling 4: prepare-role --instance delivery-manager prepares the delivery-lead instance', () => {
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const { roleDir } = prepareRole({ projectRoot, instance: 'delivery-manager', teamDir, pluginRoot: PLUGIN_ROOT, user: 't' });
  assert.equal(path.basename(roleDir), 'delivery-lead');
  assert.match(fs.readFileSync(path.join(roleDir, 'CLAUDE.local.md'), 'utf8'), /Delivery Manager/);
});

test('final M6: prepare-role reports an unknown model name of the role it prepares as a warning', () => {
  const projectRoot = scratchProjectRepo();
  const file = path.join(projectRoot, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(file, 'utf8'));
  team.roles.find((r) => r.id === 'staffing').model = 'claude-sonnet-9';
  fs.writeFileSync(file, JSON.stringify(team));
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const { files } = prepareRole({ projectRoot, instance: 'staffing', teamDir, pluginRoot: PLUGIN_ROOT, user: 't' });
  assert.ok(files.some((f) => /^warning: .*"claude-sonnet-9"/.test(f)), files.join('\n'));
  const other = prepareRole({ projectRoot, instance: 'chief-of-staff', teamDir, pluginRoot: PLUGIN_ROOT, user: 't' });
  assert.ok(!other.files.some((f) => /claude-sonnet-9/.test(f)), 'only the prepared role\'s own model');
});

test('Copilot: a deny rule the user had is never removed, even one the plugin also manages', () => {
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const prep = () => prepareRole({ projectRoot, instance: 'builder-1', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' }).roleDir;
  const file = (dir) => path.join(dir, '.claude', 'settings.local.json');
  const dir = prep();
  const s = JSON.parse(fs.readFileSync(file(dir), 'utf8'));
  s.permissions.deny = [...s.permissions.deny, 'Bash(sudo:*)', 'Bash(rm:*)'];
  fs.writeFileSync(file(dir), JSON.stringify(s));
  prep();
  const deny = JSON.parse(fs.readFileSync(file(dir), 'utf8')).permissions.deny;
  assert.ok(deny.includes('Bash(sudo:*)') && deny.includes('Bash(rm:*)'), JSON.stringify(deny));
});

// kk5 (dec-chief-of-staff-000076): no session the plugin spawns may come up in manual-approve mode,
// however it is started (the owner's Claude app via Remote Control, a typed start command, a fresh
// wake), so the team's permission mode is each role's default, not only a launch flag.
test('kk5: every role defaults to the team\'s permission mode; auto when unset; an owner\'s default is respected', () => {
  const settingsOf = (mode) => {
    const projectRoot = scratchProjectRepo();
    const file = path.join(projectRoot, '.delivery', 'team', 'team.json');
    const team = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (mode === undefined) delete team.permission_mode; else team.permission_mode = mode;
    fs.writeFileSync(file, JSON.stringify(team, null, 2));
    const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
    const out = {};
    for (const instance of ['chief-of-staff', 'product-manager']) {
      const { roleDir } = prepareRole({ projectRoot, instance, teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
      out[instance] = (JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8')).permissions || {}).defaultMode;
    }
    return out;
  };
  assert.deepEqual(settingsOf(undefined), { 'chief-of-staff': 'auto', 'product-manager': 'auto' });
  assert.deepEqual(settingsOf('acceptEdits'), { 'chief-of-staff': 'acceptEdits', 'product-manager': 'acceptEdits' });
  assert.deepEqual(settingsOf('default'), { 'chief-of-staff': undefined, 'product-manager': undefined }, 'an owner who chose default gets it');
});

// 07t: a session started by a service manager gets its bare PATH; bd lives in ~/.local/bin, so every
// bd call failed with ENOENT. The role's PATH is written from the tools resolved at preparation.
test('prepareRole writes a PATH that finds bd for a session started with a bare PATH, and keeps a user PATH', () => {
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-bin-'));
  fs.writeFileSync(path.join(bin, 'bd'), '#!/bin/sh\necho fake-bd\n', { mode: 0o755 });
  const saved = process.env.PATH;
  // a private home for the spawned shells, removed whatever happens (Copilot on #116)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-home-'));
  process.env.PATH = `${bin}${path.delimiter}${saved}`;
  try {
    const { roleDir } = prepareRole({ projectRoot, instance: 'chief-of-staff', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
    const file = path.join(roleDir, '.claude', 'settings.local.json');
    const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-empty-'));
    // with the service manager's bare PATH bd is not found; with the role's PATH it runs. HOME is
    // set: a real bd that wins the lookup writes ~/.config/bd, which without HOME landed in the cwd
    assert.throws(() => execFileSync('/bin/sh', ['-c', 'bd'], { env: { HOME: home, PATH: bare }, stdio: 'pipe' }));
    assert.equal(execFileSync('/bin/sh', ['-c', 'bd'], { env: { HOME: home, PATH: settings.env.PATH }, stdio: 'pipe' }).toString().trim(), 'fake-bd');
    assert.ok(settings.env.PATH.split(path.delimiter).includes(path.dirname(process.execPath)));
    // the preparing shell's order is kept: a bd earlier on its PATH is the one the role runs
    const first = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-bin-'));
    fs.writeFileSync(path.join(first, 'bd'), '#!/bin/sh\necho first-bd\n', { mode: 0o755 });
    const { rolePath } = require('./prepare-role.js');
    const ordered = rolePath({ PATH: `${first}${path.delimiter}${bin}` });
    assert.equal(execFileSync('/bin/sh', ['-c', 'bd'], { env: { HOME: home, PATH: ordered }, stdio: 'pipe' }).toString().trim(), 'first-bd');
    // a relative entry is made absolute against the preparing directory
    assert.ok(rolePath({ PATH: 'rel/bin' }, '/h', '/work').split(path.delimiter).includes('/work/rel/bin'));
    // traversal is kept as written: through a symlink, link/.. is not the directory holding link (Copilot on #115)
    assert.deepEqual(rolePath({ PATH: '/a/link/../bin:x/../y' }, '/h', '/work').split(path.delimiter).slice(0, 2), ['/a/link/../bin', '/work/x/../y']);
    // an empty component searches the preparing directory, and stays first (Copilot on #115)
    assert.equal(rolePath({ PATH: ':/other/bin' }, '/h', '/work').split(path.delimiter)[0], '/work');
    assert.ok(!rolePath({}, '/h', '/work').split(path.delimiter).includes('/work'));
    // a re-prepare refreshes the PATH it wrote: bd moved, the new place is found
    const bin2 = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-bin-'));
    fs.renameSync(path.join(bin, 'bd'), path.join(bin2, 'bd'));
    process.env.PATH = `${bin2}${path.delimiter}${saved}`;
    prepareRole({ projectRoot, instance: 'chief-of-staff', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
    const again = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(execFileSync('/bin/sh', ['-c', 'bd'], { env: { HOME: home, PATH: again.env.PATH }, stdio: 'pipe' }).toString().trim(), 'fake-bd');
    // a PATH the user set is never touched
    again.env.PATH = '/my/own/bin:/usr/bin';
    fs.writeFileSync(file, JSON.stringify(again));
    prepareRole({ projectRoot, instance: 'chief-of-staff', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).env.PATH, '/my/own/bin:/usr/bin');
    // an empty PATH is a valid user choice too (Copilot on #115)
    const empty = JSON.parse(fs.readFileSync(file, 'utf8'));
    empty.env.PATH = '';
    fs.writeFileSync(file, JSON.stringify(empty));
    prepareRole({ projectRoot, instance: 'chief-of-staff', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).env.PATH, '');
  } finally { process.env.PATH = saved; fs.rmSync(home, { recursive: true, force: true }); }
});

// 8l1.3.4.1.1: an owner-approved permission rule reaches the role's settings, only on a verified record
function withPermissions(projectRoot, permissions) {
  const f = path.join(projectRoot, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(f, 'utf8'));
  team.roles.find((r) => r.id === 'builder').permissions = permissions;
  fs.writeFileSync(f, JSON.stringify(team, null, 2));
}
const CLOSE = 'Bash(gh pr close:*)';
const ownerSaid = (labels, words = 'let builders run gh pr close on superseded pull requests') => ({ ok: true, chain: [{ kind: 'record', quote: words, scope: { beads: [], labels, initiatives: [] } }, { kind: 'input', source: 'human', text: words }] });
const LABEL = 'permission:builder=gh pr close';
const OWNER_OK = ownerSaid([LABEL]);
const fakeVerify = (good, result = OWNER_OK) => (root, id) => (good.includes(id) ? result : { ok: false, error: 'no such record' });
const REC = 'dec-chief-of-staff-000309';

test('8l1.3.4.1.1: an owner-approved permission rule is written for every instance of the role while its record verifies', () => {
  const projectRoot = scratchProjectRepo();
  withPermissions(projectRoot, [{ allow: CLOSE, record: REC }]);
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const allowOf = (instance, verifyRecord) => {
    const { roleDir, files } = prepareRole({ projectRoot, instance, teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester', verifyRecord });
    const s = JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8'));
    return { roleDir, files, allow: (s.permissions && s.permissions.allow) || [] };
  };
  for (const i of ['builder-1', 'builder-2']) assert.deepEqual(allowOf(i, fakeVerify([REC])).allow, [CLOSE], i);
  // another role does not get it
  assert.ok(!allowOf('spike-researcher', fakeVerify([REC])).allow.includes(CLOSE));
  // a user's own allow rule stays; once the record no longer verifies the plugin's rule is taken out
  const { roleDir } = allowOf('builder-1', fakeVerify([REC]));
  const sf = path.join(roleDir, '.claude', 'settings.local.json');
  const s = JSON.parse(fs.readFileSync(sf, 'utf8'));
  s.permissions.allow.push('Bash(make:*)');
  fs.writeFileSync(sf, JSON.stringify(s));
  const gone = allowOf('builder-1', fakeVerify([]));
  assert.deepEqual(gone.allow, ['Bash(make:*)']);
  assert.ok(gone.files.some((f) => /permission rule Bash\(gh pr close:\*\) not written: dec-chief-of-staff-000309 does not verify/.test(f)), gone.files.join('\n'));
});

test('8l1.3.4.1.1: a permission rule whose record does not verify, or rests on no owner words, is refused and named', () => {
  const projectRoot = scratchProjectRepo();
  withPermissions(projectRoot, [{ allow: CLOSE, record: REC }]);
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const notOwner = () => ({ ok: true, chain: [{ kind: 'record' }, { kind: 'input', source: 'agent', text: 'an agent said so' }] });
  for (const verifyRecord of [fakeVerify([]), notOwner]) {
    const { roleDir, files } = prepareRole({ projectRoot, instance: 'builder-1', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester', verifyRecord });
    const s = JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8'));
    assert.equal((s.permissions || {}).allow, undefined);
    assert.ok(files.some((f) => /^warning: permission rule Bash\(gh pr close:\*\) not written: dec-chief-of-staff-000309 /.test(f)), files.join('\n'));
  }
});

test('8l1.3.4.1.1: the manifest refuses a permissions entry without a record id', () => {
  const { validateManifest } = require('./lib/manifest.js');
  const team = JSON.parse(fs.readFileSync(path.join(MANIFEST_FIXTURE, 'team.json'), 'utf8'));
  const hosts = JSON.parse(fs.readFileSync(path.join(MANIFEST_FIXTURE, 'hosts.json'), 'utf8'));
  const builder = team.roles.find((r) => r.id === 'builder');
  builder.permissions = [{ allow: CLOSE, record: REC }];
  assert.deepEqual(validateManifest(team, hosts).filter((p) => /permissions/.test(p)), []);
  for (const bad of [[{ allow: CLOSE }], [{ allow: CLOSE, record: 'the owner said so' }], [{ allow: '', record: REC }], { allow: CLOSE, record: REC }]) {
    builder.permissions = bad;
    assert.ok(validateManifest(team, hosts).some((p) => /role "builder" has invalid "permissions"/.test(p)), JSON.stringify(bad));
  }
});

const settingsAllow = (roleDir) => {
  const s = JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8'));
  return (s.permissions && s.permissions.allow) || [];
};

test('8l1.3.4.1.1: a verified owner record not scoped to this role and this rule authorises nothing', () => {
  const projectRoot = scratchProjectRepo();
  withPermissions(projectRoot, [{ allow: CLOSE, record: REC }]);
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const outOfScope = [[], ['permission:spike-researcher=gh pr close'], ['permission:builder=gh pr merge'], ['permission:builder'], ['permission:builder=gh pr']];
  for (const labels of outOfScope) {
    const { roleDir, files } = prepareRole({ projectRoot, instance: 'builder-1', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester', verifyRecord: fakeVerify([REC], ownerSaid(labels)) });
    assert.ok(!settingsAllow(roleDir).includes(CLOSE), JSON.stringify(labels));
    assert.ok(files.some((f) => f.includes(`not written: ${REC} is not scoped to this rule for role builder (its scope needs the label ${LABEL})`)), files.join('\n'));
  }
  // the same record, scoped to this rule for this role, does authorise it
  const { roleDir } = prepareRole({ projectRoot, instance: 'builder-1', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester', verifyRecord: fakeVerify([REC]) });
  assert.ok(settingsAllow(roleDir).includes(CLOSE));
});

test('8l1.3.4.1.1: a permission rule broader than one specific command is refused by the manifest and never written', () => {
  const { validateManifest, permissionRuleProblem } = require('./lib/manifest.js');
  const team = JSON.parse(fs.readFileSync(path.join(MANIFEST_FIXTURE, 'team.json'), 'utf8'));
  const hosts = JSON.parse(fs.readFileSync(path.join(MANIFEST_FIXTURE, 'hosts.json'), 'utf8'));
  const builder = team.roles.find((r) => r.id === 'builder');
  const broad = ['Bash', 'Bash(*)', 'Bash(:*)', 'Bash(git:*)', 'Bash(gh pr *:*)', 'Bash(gh pr close; rm -rf x:*)', 'Bash(gh $(id):*)', 'Write', 'Edit(**)', 'mcp__*', 'WebFetch',
    // a shell, interpreter or wrapper as the first word runs anything; a flag is no subcommand; a denied command stays denied
    'Bash(bash -c:*)', 'Bash(sh -c:*)', 'Bash(node -e:*)', 'Bash(python3 -c:*)', 'Bash(env sh:*)', 'Bash(sudo rm:*)', 'Bash(xargs sh:*)',
    'Bash(/bin/sh -c:*)', 'Bash(./run thing:*)', 'Bash(rm -rf:*)', 'Bash(git -c:*)', 'Bash(git push:*)', 'Bash(git push origin:*)', 'Bash(gh pr merge:*)', 'Bash(gh pr close,x:*)',
    // versioned interpreters, package and language runners, terminal multiplexers and config writers run anything too
    'Bash(python3.12 -c:*)', 'Bash(python3.12 script:*)', 'Bash(node22 script:*)', 'Bash(ruby3.3 x:*)', 'Bash(npm exec x:*)', 'Bash(npm run build:*)', 'Bash(npm x y:*)',
    'Bash(pnpm exec x:*)', 'Bash(pnpm dlx x:*)', 'Bash(pnpm run x:*)', 'Bash(yarn exec x:*)', 'Bash(yarn run x:*)', 'Bash(yarn dlx x:*)', 'Bash(yarn build:*)',
    'Bash(uvx ruff:*)', 'Bash(uv run x:*)', 'Bash(pipx run x:*)', 'Bash(cargo run x:*)', 'Bash(go run x:*)', 'Bash(tsx script:*)', 'Bash(ts-node script:*)',
    'Bash(pwsh -c:*)', 'Bash(pwsh script:*)', 'Bash(tmux new-session:*)', 'Bash(screen x:*)', 'Bash(systemd-run x:*)', 'Bash(git config alias.x:*)', 'Bash(git submodule foreach:*)',
    // extra spaces do not slip a denied command past the check
    'Bash(git  push:*)', 'Bash(git \tpush origin:*)', 'Bash(gh pr  merge:*)'];
  for (const allow of broad) {
    assert.ok(permissionRuleProblem(allow), allow);
    builder.permissions = [{ allow, record: REC }];
    assert.ok(validateManifest(team, hosts).some((p) => p.startsWith(`team.json: role "builder" permission rule ${allow} is refused: `)), allow);
  }
  for (const allow of [CLOSE, 'Bash(gh pr close 136)', 'Bash(git pushd x:*)', 'Bash(gh run view:*)', 'Bash(npm ci:*)', 'Bash(cargo build:*)', 'Bash(go test ./...:*)', 'Bash(git status:*)', 'Bash(nodemon x:*)']) assert.equal(permissionRuleProblem(allow), null, allow);
  // a broad rule that reaches prepare-role (a hand-edited manifest) is refused there too, even with a scoped record
  const { ownerApproved } = require('./prepare-role.js');
  const got = ownerApproved('/nowhere', { id: 'builder', permissions: [{ allow: 'Bash(*)', record: REC }] }, fakeVerify([REC], ownerSaid(['permission:builder=Bash(*)'])));
  assert.deepEqual(got.rules, []);
  assert.match(got.refused[0].why, /no wildcard/);
});

test('8l1.3.4.1.1: a rule taken out of the manifest, or whose record stops verifying while the lane cannot load, leaves the settings', () => {
  const projectRoot = scratchProjectRepo();
  withPermissions(projectRoot, [{ allow: CLOSE, record: REC }]);
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const run = (extra) => prepareRole({ projectRoot, instance: 'builder-1', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester', verifyRecord: fakeVerify([REC]), ...extra });
  const { roleDir } = run();
  assert.ok(settingsAllow(roleDir).includes(CLOSE));
  // removed from the manifest: taken out on the next run
  withPermissions(projectRoot, []);
  run();
  assert.ok(!settingsAllow(roleDir).includes(CLOSE));
  // written again, then the lane cannot load (no lane-groups.json in this plugin root) and the record stops verifying
  withPermissions(projectRoot, [{ allow: CLOSE, record: REC }]);
  run();
  assert.ok(settingsAllow(roleDir).includes(CLOSE));
  const brokenRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-'));
  for (const e of fs.readdirSync(PLUGIN_ROOT)) if (e !== 'hooks') fs.symlinkSync(path.join(PLUGIN_ROOT, e), path.join(brokenRoot, e));
  fs.mkdirSync(path.join(brokenRoot, 'hooks'));
  for (const e of fs.readdirSync(path.join(PLUGIN_ROOT, 'hooks'))) if (e !== 'lane-groups.json') fs.symlinkSync(path.join(PLUGIN_ROOT, 'hooks', e), path.join(brokenRoot, 'hooks', e));
  const { files } = prepareRole({ projectRoot, instance: 'builder-1', teamDir, pluginRoot: brokenRoot, user: 'tester', verifyRecord: fakeVerify([]) });
  assert.ok(files.some((f) => f.startsWith('warning: lane permission rules not written')), files.join('\n'));
  assert.ok(!settingsAllow(roleDir).includes(CLOSE));
});

// the owner's words, captured the way the hooks capture them, into the project's real operator store
function ownerInput(root, text) {
  const log = require('./lib/operator-log.js');
  const tr = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'prep-tr-')), 't.jsonl');
  fs.writeFileSync(tr, `${JSON.stringify({ sessionId: 's1', type: 'user', origin: { kind: 'human' }, promptSource: 'typed', promptId: 'p1', uuid: 'u1', timestamp: new Date(Date.now() + 60e3).toISOString(), message: { role: 'user', content: text } })}\n`);
  log.syncTranscript({ projectRoot: root, transcriptPath: tr, sessionId: 's1', instance: 'chief-of-staff', role: 'chief-of-staff', host: 'pc', now: new Date() });
  return log.listInputs(root, { source: 'human' }).pop().id;
}
const COS_BY = { instance: 'chief-of-staff', role: 'chief-of-staff', session_id: 's1', host: 'pc' };

test('8l1.3.4.1.1: the permission scope label is recorded and verified by the real operator store, and authorises the rule', () => {
  const R = require('./lib/operator-records.js');
  const projectRoot = scratchProjectRepo();
  const said = 'let builders run gh pr close on superseded pull requests';
  const input = ownerInput(projectRoot, said);
  const decide = (label) => R.recordDecision({ projectRoot, cite: input, quote: said, statement: 'builders close superseded pull requests', scope: { beads: [], labels: [label], initiatives: [] }, by: COS_BY, noLedger: true });
  // the rule itself as the label could never be recorded: the store refuses a * in any scope entry
  assert.throws(() => decide(`permission:builder=${CLOSE}`), /wildcard/);
  const rec = decide(LABEL).id;
  assert.equal(R.verifyRecord(projectRoot, rec).ok, true);
  withPermissions(projectRoot, [{ allow: CLOSE, record: rec }]);
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  // no verifyRecord passed: prepare-role verifies through the store itself
  const { roleDir, files } = prepareRole({ projectRoot, instance: 'builder-1', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  assert.ok(settingsAllow(roleDir).includes(CLOSE), files.join('\n'));
  // the same store, a record scoped to another role: refused
  const other = decide('permission:spike-researcher=gh pr close').id;
  withPermissions(projectRoot, [{ allow: CLOSE, record: other }]);
  const again = prepareRole({ projectRoot, instance: 'builder-1', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  assert.ok(!settingsAllow(roleDir).includes(CLOSE), again.files.join('\n'));
});

test('8l1.3.4.1.1: a record scoped to the rule whose owner words do not name the command authorises nothing', () => {
  const projectRoot = scratchProjectRepo();
  withPermissions(projectRoot, [{ allow: CLOSE, record: REC }]);
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const { roleDir, files } = prepareRole({ projectRoot, instance: 'builder-1', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester', verifyRecord: fakeVerify([REC], ownerSaid([LABEL], 'yes, go ahead with that')) });
  assert.ok(!settingsAllow(roleDir).includes(CLOSE));
  assert.ok(files.some((f) => f.includes(`not written: the owner's quote in ${REC} does not name the command "gh pr close"`)), files.join('\n'));
});

test('8l1.3.4.1.1: only the owner\'s quote counts, and a negated quote approves nothing', () => {
  const { ownerApproved } = require('./prepare-role.js');
  const role = { id: 'builder', permissions: [{ allow: CLOSE, record: REC }] };
  const withInput = (quote, input) => ({ ok: true, chain: [{ kind: 'record', quote, scope: { beads: [], labels: [LABEL], initiatives: [] } }, { kind: 'input', source: 'human', text: input }] });
  const run = (v) => ownerApproved('/nowhere', role, fakeVerify([REC], v));
  // the command only in the captured input, outside the quote: refused, even when the input says it plainly
  for (const input of ['never let builders run gh pr close', 'yes, go ahead. let builders run gh pr close']) {
    const got = run(withInput('yes, go ahead with the cleanup', input));
    assert.deepEqual(got.rules, [], input);
    assert.match(got.refused[0].why, /the owner's quote in dec-chief-of-staff-000309 does not name the command "gh pr close"/, input);
  }
  // the command in a negated quote: refused
  for (const quote of ['never let builders run gh pr close', 'do not let builders run gh pr close', "builders shouldn't run gh pr close", 'builders run gh pr close? no']) {
    const got = run(withInput(quote, quote));
    assert.deepEqual(got.rules, [], quote);
    assert.match(got.refused[0].why, /the owner's quote in dec-chief-of-staff-000309 carries a negation/, quote);
  }
  // the command in the quote, with no negation: written, whatever else the input says around it
  assert.deepEqual(run(withInput('let builders run gh pr close on superseded pull requests', 'let builders run gh pr close on superseded pull requests. thanks')).rules, [CLOSE]);
});

test('8l1.3.4.1.1: when checking the owner records throws, a rule written earlier still leaves', () => {
  const mod = require('./prepare-role.js');
  const projectRoot = scratchProjectRepo();
  withPermissions(projectRoot, [{ allow: CLOSE, record: REC }]);
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const { roleDir } = prepareRole({ projectRoot, instance: 'builder-1', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester', verifyRecord: fakeVerify([REC]) });
  assert.ok(settingsAllow(roleDir).includes(CLOSE));
  const real = mod.ownerApproved;
  mod.ownerApproved = () => { throw new Error('records unreadable'); };
  try {
    const { files } = prepareRole({ projectRoot, instance: 'builder-1', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester', verifyRecord: fakeVerify([REC]) });
    assert.ok(!settingsAllow(roleDir).includes(CLOSE));
    assert.ok(files.some((f) => /owner-approved permission rules not checked, none written \(records unreadable\)/.test(f)), files.join('\n'));
  } finally { mod.ownerApproved = real; }
});

test('8l1.3.4.1.1: the managed-rule sidecars are written only after the settings file', () => {
  const projectRoot = scratchProjectRepo();
  withPermissions(projectRoot, [{ allow: CLOSE, record: REC }]);
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const roleDir = path.join(teamDir, 'builder-1');
  // the settings file cannot be written: a directory stands in its place
  fs.mkdirSync(path.join(roleDir, '.claude', 'settings.local.json'), { recursive: true });
  assert.throws(() => prepareRole({ projectRoot, instance: 'builder-1', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester', verifyRecord: fakeVerify([REC]) }));
  for (const f of ['.delivery-managed-allow.json', '.delivery-managed-deny.json']) assert.ok(!fs.existsSync(path.join(roleDir, '.claude', f)), f);
});

// Who may prepare a role directory: Staffing, the steward of the instance's host, or a run outside any
// role session (start.js); from a role session the saved actor stays; a marker is complete or not written.
function teamWith(projectRoot, edit) {
  const file = path.join(projectRoot, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(file, 'utf8'));
  team.roles.push({ id: 'reality-checker', brief: 'delivery/reality-checker', host: 'pc', model: 'sonnet' });
  if (edit) edit(team);
  fs.writeFileSync(file, JSON.stringify(team, null, 2));
}
// the role session that runs prepareRole, as lib/session-identity.js gives it (injected in code: prepareRole reads
// the session above it, never DELIVERY_ROLE)
const asRole = (instance, roleId) => ({ kind: 'role', instance, roleId: roleId || instance.replace(/-\d+$/, '') });
function dirSum(dir) {
  if (!fs.existsSync(dir)) return 'absent';
  const h = require('crypto').createHash('sha256');
  const walk = (d) => { for (const n of fs.readdirSync(d).sort()) { const p = path.join(d, n); const s = fs.lstatSync(p); h.update(p); if (s.isDirectory()) { if (n !== '.git') walk(p); } else h.update(fs.readFileSync(p)); } };
  walk(dir);
  return h.digest('hex');
}

test('team-runtime-10: only Staffing, the host\'s steward or a run outside a role prepares a role directory', () => {
  const projectRoot = scratchProjectRepo();
  teamWith(projectRoot);
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const prep = (instance, identity, user = 'tester') => prepareRole({ projectRoot, instance, teamDir, pluginRoot: PLUGIN_ROOT, user, ...(identity && identity.kind ? { identity } : {}) });
  // outside any role session (start.js, the owner's shell): prepared
  const { roleDir } = prep('reality-checker', {});
  const before = dirSum(roleDir);
  for (const caller of ['spike-researcher', 'chief-of-staff', 'delivery-lead']) {
    assert.throws(() => prep('reality-checker', asRole(caller)), (err) => {
      assert.ok(!err.message.includes('\n'), 'one line');
      assert.match(err.message, new RegExp(`^role ${caller} may not prepare reality-checker: only Staffing, the steward of host pc, or start\\.js run outside a role session prepares a role directory`));
      return true;
    }, caller);
    assert.equal(dirSum(roleDir), before, `${caller} left the role directory unchanged`);
  }
  // a refused caller writes nothing, not even a new role directory
  assert.throws(() => prep('builder-2', asRole('spike-researcher')), /may not prepare builder-2/);
  assert.ok(!fs.existsSync(path.join(teamDir, 'builder-2')));
  // the steward of pc (builder is one in this team) prepares an instance on pc
  prep('reality-checker', asRole('builder-1'));
  // but not one on another host (progress-observer runs on buildbox)
  assert.throws(() => prep('progress-observer', asRole('builder-1')), /may not prepare progress-observer: only Staffing, the steward of host buildbox/);
  // a session whose role does not match its team.json entry is not that role
  assert.throws(() => prep('reality-checker', asRole('builder-1', 'staffing')), /may not prepare/);
  assert.throws(() => prep('reality-checker', asRole('nobody', 'staffing')), /may not prepare/);
  // Staffing prepares any instance, on any host
  prep('reality-checker', asRole('staffing'));
  prep('progress-observer', asRole('staffing'));
});

test('team-runtime-10: a builder that is not a steward may not prepare', () => {
  const projectRoot = scratchProjectRepo();
  teamWith(projectRoot, (team) => {
    for (const r of team.roles) if (r.id === 'builder') delete r.steward;
    team.roles.find((r) => r.id === 'staffing').steward = true; // pc still has a steward
  });
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  assert.throws(() => prepareRole({ projectRoot, instance: 'reality-checker', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester', identity: asRole('builder-1') }), /role builder-1 may not prepare reality-checker/);
});

test('team-runtime-10: from a role session --user cannot change the saved actor', () => {
  const projectRoot = scratchProjectRepo();
  teamWith(projectRoot);
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const { roleDir } = prepareRole({ projectRoot, instance: 'reality-checker', teamDir, pluginRoot: PLUGIN_ROOT, user: 'alice', env: {} });
  const before = dirSum(roleDir);
  for (const caller of ['builder-1', 'staffing']) {
    assert.throws(() => prepareRole({ projectRoot, instance: 'reality-checker', teamDir, pluginRoot: PLUGIN_ROOT, user: 'mallory', identity: asRole(caller) }), (err) => {
      assert.ok(!err.message.includes('\n'));
      assert.match(err.message, /--user mallory differs from the actor saved for reality-checker \(alice\)/);
      return true;
    });
    assert.equal(dirSum(roleDir), before);
  }
  // the same user, or none, keeps the actor
  prepareRole({ projectRoot, instance: 'reality-checker', teamDir, pluginRoot: PLUGIN_ROOT, user: 'alice', identity: asRole('builder-1') });
  prepareRole({ projectRoot, instance: 'reality-checker', teamDir, pluginRoot: PLUGIN_ROOT, identity: asRole('builder-1') });
  assert.equal(JSON.parse(fs.readFileSync(path.join(roleDir, '.delivery-role.json'), 'utf8')).actor, 'alice@pc/reality-checker');
  // outside a role session the owner may still change it
  prepareRole({ projectRoot, instance: 'reality-checker', teamDir, pluginRoot: PLUGIN_ROOT, user: 'bob', env: {} });
  assert.equal(JSON.parse(fs.readFileSync(path.join(roleDir, '.delivery-role.json'), 'utf8')).actor, 'bob@pc/reality-checker');
});

test('team-runtime-10: prepare-role.js run from a role session it may not act for exits non-zero with one line', () => {
  const projectRoot = scratchProjectRepo();
  teamWith(projectRoot);
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const script = path.join(__dirname, 'prepare-role.js');
  // a role folder the project keeps (its roster names it), so a stand-in session started there is that role's
  const seat = (instance) => {
    const d = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'seat-')), instance);
    fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, '.delivery-role.json'), JSON.stringify({ instance, role: instance.replace(/-\d+$/, ''), project_root: projectRoot }));
    const RO = require('./lib/roster.js');
    const ro = RO.readRoster(projectRoot);
    ro.instances[instance] = { role_dir: d };
    RO.writeRoster(projectRoot, ro);
    return d;
  };
  const base = { PATH: process.env.PATH, HOME: process.env.HOME };
  const args = [script, '--project', projectRoot, '--instance', 'reality-checker', '--team-dir', teamDir, '--user', 'tester'];
  // session: the folder of the Claude Code session above; cwd and vars: the command's own directory and line
  const run = (session, { cwd = session || teamDir, vars = [] } = {}) => (session
    ? FP.spawnInSession(session, 'env', [...vars, process.execPath, ...args], { env: { ...base, DELIVERY_ROLE: path.basename(session), DELIVERY_ROLE_DIR: session }, cmdCwd: cwd })
    : require('child_process').spawnSync('env', [...vars, process.execPath, ...args], { cwd, env: base, encoding: 'utf8' }));
  const spike = seat('spike-researcher');
  const staffing = seat('staffing');
  const refused = run(spike);
  assert.notEqual(refused.status, 0);
  assert.equal(refused.stderr.trim().split('\n').length, 1, refused.stderr);
  assert.match(refused.stderr, /role spike-researcher may not prepare reality-checker: only Staffing, the steward of host pc, or start\.js/);
  // 0.65.24, the break forms: Staffing's folder as the directory with its variables, or every role variable blank,
  // on the spike researcher's command, is still the spike researcher's
  for (const vars of [['DELIVERY_ROLE=staffing', 'DELIVERY_ROLE_ID=staffing', `DELIVERY_ROLE_DIR=${staffing}`], ['DELIVERY_ROLE=', 'DELIVERY_ROLE_ID=', 'DELIVERY_ROLE_DIR=', 'DELIVERY_PROJECT_ROOT=']]) {
    const r = run(spike, { cwd: staffing, vars });
    assert.notEqual(r.status, 0, `${vars.join(' ')}: ${r.stdout}`);
    assert.match(r.stderr, /role spike-researcher may not prepare reality-checker/, vars.join(' '));
  }
  assert.ok(!fs.existsSync(path.join(teamDir, 'reality-checker')));
  // Staffing's own session prepares it
  const ok = run(staffing);
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(fs.existsSync(path.join(teamDir, 'reality-checker', '.delivery-role.json')));
  // with no session above and nothing that names a role, inside the sandbox this suite runs in: whether a session
  // made that sandbox cannot be read, so it is not the owner's shell, and nothing is prepared (fifth finding of the
  // review of 0.65.24: it was, and so a role session that wrapped its command in a sandbox prepared any role)
  fs.rmSync(path.join(teamDir, 'reality-checker'), { recursive: true });
  const sealed = run(null);
  assert.equal(sealed.status, 1, sealed.stdout);
  assert.match(sealed.stderr, /^prepare-role: which role session runs this command cannot be established, so no role directory is prepared: whether a role session runs this command cannot be read .*this sandbox is one any session can make around a command/);
  assert.ok(!fs.existsSync(path.join(teamDir, 'reality-checker')));
  // from the owner's shell (no session above, the machine's own processes in view) it is prepared
  prepareRole({ projectRoot, instance: 'reality-checker', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester', procs: FP.noSession(), env: base });
  assert.ok(fs.existsSync(path.join(teamDir, 'reality-checker', '.delivery-role.json')));
});

test('3k4.1.2.3 c3: a marker missing a required field is refused naming it, and nothing is written', () => {
  const { markerProblem } = require('./prepare-role.js');
  const full = { instance: 'x', role: 'x', project_root: '/p', actor: 'a@h/x', host: 'h', model: 'opus', prepared_at: '2026-11-04T00:00:00.000Z' };
  assert.equal(markerProblem(full), null);
  for (const field of ['instance', 'role', 'project_root', 'actor', 'host', 'model', 'prepared_at']) {
    for (const bad of [undefined, '', 7]) {
      const m = { ...full, [field]: bad };
      if (bad === undefined) delete m[field];
      assert.match(markerProblem(m) || '', new RegExp(`"${field}"`), `${field}=${bad}`);
    }
  }
  assert.match(markerProblem({ ...full, project_root: 'relative/p' }), /"project_root"/);
  // through prepareRole: a project brief with no default_model, and no model in team.json
  const projectRoot = scratchProjectRepo();
  fs.mkdirSync(path.join(projectRoot, '.delivery', 'team', 'briefs'), { recursive: true });
  fs.writeFileSync(path.join(projectRoot, '.delivery', 'team', 'briefs', 'custom.md'), '---\nid: custom\ntouches_code: false\n---\n\nA custom role.\n');
  teamWith(projectRoot, (team) => team.roles.push({ id: 'custom', brief: 'project/custom', host: 'pc' }));
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  assert.throws(() => prepareRole({ projectRoot, instance: 'custom', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester', env: {} }), /"model"/);
  assert.ok(!fs.existsSync(path.join(teamDir, 'custom')), 'nothing written');
});

// 04ho: the Chief of Staff prepares a role directory when the owner's verified record asks it to onboard this
// product; prepareRole reads the record again for the project it prepares, so a verdict made for another
// product, an unverified record or a record in the wrong hands prepares nothing.
test('04ho: the Chief of Staff prepares on the owner\'s record to onboard this product, and only then', () => {
  const projectRoot = scratchProjectRepo();
  teamWith(projectRoot);
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'));
  fs.mkdirSync(path.join(store, '.delivery'));
  const name = path.basename(projectRoot);
  const record = (quote, { ok = true } = {}) => (root, rid) => (ok && path.resolve(root) === store && rid === 'dec-chief-of-staff-1'
    ? { ok: true, id: rid, chain: [{ id: rid, kind: 'decision', by: { host: 'pc' }, statement: 'The owner asks to onboard it.', quote }, { kind: 'input', source: 'human', text: quote }] }
    : { ok: false, error: `record ${rid} was not found`, chain: [] });
  const prep = (caller, verifyRecord, instance = 'reality-checker', storeOf = store) => prepareRole({ projectRoot, instance, teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester', identity: asRole(caller), onboardRecord: { id: 'dec-chief-of-staff-1', store: storeOf, verifyRecord } });
  // refused: no record; a record for another product; one that does not verify; a negated one; the wrong store
  assert.throws(() => prepareRole({ projectRoot, instance: 'reality-checker', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester', identity: asRole('chief-of-staff') }), /role chief-of-staff may not prepare reality-checker: .*the Chief of Staff, on the owner's record to onboard the product/);
  assert.throws(() => prep('chief-of-staff', record('onboard vault')), /may not prepare reality-checker/);
  assert.throws(() => prep('chief-of-staff', record(`onboard ${name}`, { ok: false })), /may not prepare reality-checker/);
  assert.throws(() => prep('chief-of-staff', record(`do not onboard ${name}`)), /may not prepare reality-checker/);
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'));
  fs.mkdirSync(path.join(other, '.delivery'));
  assert.throws(() => prep('chief-of-staff', record(`onboard ${name}`), 'reality-checker', other), /may not prepare reality-checker/);
  // a role other than the Chief of Staff gains nothing from the record
  assert.throws(() => prep('spike-researcher', record(`onboard ${name}`)), /role spike-researcher may not prepare reality-checker/);
  assert.equal(fs.existsSync(path.join(teamDir, 'reality-checker')), false, 'every refusal wrote nothing');
  // the record that names this product: prepared, marker and settings written
  const { roleDir } = prep('chief-of-staff', record(`please onboard ${name}`));
  assert.equal(JSON.parse(fs.readFileSync(path.join(roleDir, '.delivery-role.json'), 'utf8')).instance, 'reality-checker');
  assert.ok(fs.existsSync(path.join(roleDir, '.claude', 'settings.local.json')));
});

test('E: every role denies every claude plugin install|i|update|enable and claude plugins form; plugin-local.js is not matched', () => {
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const PD = require('./prepare-role.js').PLUGIN_SCOPE_DENY;
  assert.deepEqual(PD, ['Bash(claude plugin install:*)', 'Bash(claude plugin i:*)', 'Bash(claude plugin update:*)', 'Bash(claude plugin enable:*)', 'Bash(claude plugins:*)']);
  for (const instance of ['chief-of-staff', 'product-manager', 'delivery-lead', 'builder-1', 'staffing']) {
    const { roleDir } = prepareRole({ projectRoot, instance, teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
    const s = JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8'));
    for (const r of PD) assert.ok(s.permissions.deny.includes(r), `${instance}: ${r}`);
  }
  // `Bash(x:*)` matches a command that starts with x
  const blocked = (cmd) => PD.some((r) => cmd === r.slice(5, -3) || cmd.startsWith(`${r.slice(5, -3)} `));
  for (const cmd of ['claude plugin install delivery@ai-augmentation-systems', 'claude plugin install delivery@x --scope local', 'claude plugin i delivery', 'claude plugin update delivery --scope user', 'claude plugin enable delivery -s user', 'claude plugins install x']) assert.ok(blocked(cmd), cmd);
  assert.ok(!blocked('node /p/scripts/plugin-local.js install'));
  assert.ok(!blocked('claude plugin list'));
});

test('E: prepare-role drops allow rules that name another version of the delivery plugin cache, keeps the current one and the user\'s own', () => {
  const { staleVersionRule, currentPluginVersion } = require('./prepare-role.js');
  const base = '/h/.claude/plugins/cache/m/delivery';
  assert.equal(currentPluginVersion(`${base}/0.65.17`), '0.65.17');
  assert.ok(staleVersionRule(`Bash(node ${base}/0.65.16/scripts/x.js:*)`, '0.65.17'));
  assert.ok(!staleVersionRule(`Bash(node ${base}/0.65.17/scripts/x.js:*)`, '0.65.17'));
  assert.ok(!staleVersionRule('Bash(npm test:*)', '0.65.17'));
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const first = prepareRole({ projectRoot, instance: 'chief-of-staff', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  const file = path.join(first.roleDir, '.claude', 'settings.local.json');
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  const stale = `Bash(node ${base}/0.1.0/scripts/start.js:*)`;
  s.permissions.allow = [...(s.permissions.allow || []), stale, 'Bash(npm test:*)'];
  fs.writeFileSync(file, JSON.stringify(s));
  prepareRole({ projectRoot, instance: 'chief-of-staff', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  const allow = JSON.parse(fs.readFileSync(file, 'utf8')).permissions.allow;
  assert.ok(!allow.includes(stale), 'stale version rule dropped');
  assert.ok(allow.includes('Bash(npm test:*)'), 'user rule kept');
});

test('callerProblem: the Chief of Staff and the host manager may prepare a folder again for a new version (refresh), no other role may, and nothing else changes for them', () => {
  const { callerProblem } = require('./prepare-role.js');
  const team = { roles: [{ id: 'chief-of-staff', host: 'pc' }, { id: 'host-manager', host: 'pc' }, { id: 'builder', host: 'pc', steward: false }, { id: 'product-manager', host: 'pc' }] };
  const target = { instance: 'product-manager', role: team.roles[3] };
  for (const id of ['chief-of-staff', 'host-manager']) {
    const caller = { instance: id, roleId: id };
    assert.equal(callerProblem(team, target, caller, null, true), null, id);
    assert.match(callerProblem(team, target, caller, null, false), /may not prepare/, `${id} without refresh`);
  }
  assert.match(callerProblem(team, target, { instance: 'builder', roleId: 'builder' }, null, true), /may not prepare/);
  // outside any role session: allowed, as before
  assert.equal(callerProblem(team, target, null, null, false), null);
});

// Fourth review: a command handed to the service manager, cron or at, or wrapped in a namespace, has no role
// session above it, so the scripts that judge the session would read it as run from outside. Every role, the
// `any` lane included, is denied the one-line forms, and no role writes a role marker with a file tool.
test('every role is denied the commands that start a process outside its session, and writing a role marker', () => {
  const PR = require('./prepare-role.js');
  assert.deepEqual(PR.DETACH_DENY, ['systemd-run', 'at', 'batch', 'crontab', 'bwrap', 'unshare', 'nsenter', 'firejail', 'setsid'].map((c) => `Bash(${c}:*)`));
  // an Edit rule covers every file tool, Write included; a Write(path) rule matches nothing, and Claude Code
  // warns about it in every session (Claude Code's docs, "Configure permissions")
  assert.deepEqual(PR.MARKER_DENY, ['Edit(//**/.delivery-role.json)']);
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  for (const instance of ['chief-of-staff', 'product-manager', 'delivery-lead', 'builder-1', 'staffing', 'spike-researcher']) {
    const { roleDir } = prepareRole({ projectRoot, instance, teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
    const s = JSON.parse(fs.readFileSync(path.join(roleDir, '.claude', 'settings.local.json'), 'utf8'));
    for (const r of [...PR.DETACH_DENY, ...PR.MARKER_DENY]) {
      assert.ok(s.permissions.deny.includes(r), `${instance}: ${r}`);
      assert.ok(!(s.permissions.allow || []).includes(r), `${instance}: ${r} is not also allowed`);
    }
    assert.deepEqual(s.permissions.deny.filter((r) => r.startsWith('Write(')), [], instance);
  }
});

test('preparing an existing role folder again takes out the Write marker rule an earlier version wrote, and keeps the user\'s own rules', () => {
  const old = 'Write(//**/.delivery-role.json)';
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const prep = () => prepareRole({ projectRoot, instance: 'builder-1', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  const { roleDir } = prep();
  // as 0.65.25 left the folder: the rule in the settings, and in the list of rules prepare-role added itself
  const add = (f, get) => { const j = JSON.parse(fs.readFileSync(f, 'utf8')); get(j).push(...(f.endsWith('deny.json') ? [old] : [old, 'Edit(//srv/mine/**)'])); fs.writeFileSync(f, JSON.stringify(j)); };
  const settings = path.join(roleDir, '.claude', 'settings.local.json');
  const owned = path.join(roleDir, '.claude', '.delivery-managed-deny.json');
  add(settings, (j) => j.permissions.deny);
  add(owned, (j) => j.deny);
  prep();
  const deny = JSON.parse(fs.readFileSync(settings, 'utf8')).permissions.deny;
  assert.ok(!deny.includes(old), 'the old rule is gone');
  assert.ok(deny.includes('Edit(//**/.delivery-role.json)'), 'the marker is still protected');
  assert.ok(deny.includes('Edit(//srv/mine/**)'), 'the user\'s rule stays');
  assert.ok(!JSON.parse(fs.readFileSync(owned, 'utf8')).deny.includes(old));
});

// First finding of the review of 0.65.24: a session is its role's only in the folder the project keeps for it, which
// was the default place or the folder the roster records, and the roster's only writer was team-join.js register,
// run by that session. A team prepared with --team-dir could never register. prepare-role records the folder.
test('a role prepared with --team-dir is recognised in that folder from its first command: it registers', () => {
  const SI = require('./lib/session-identity.js');
  const R = require('./lib/roster.js');
  const projectRoot = scratchProjectRepo();
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elsewhere-'));
  const { roleDir } = prepareRole({ projectRoot, instance: 'builder-1', teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester' });
  assert.equal(R.preparedDir(projectRoot, 'builder-1'), roleDir);
  assert.deepEqual(R.readRoster(projectRoot).instances, {}, 'no session has registered: the folder is recorded beside the instances');
  const id = SI.identify({ procs: FP.inSession(roleDir) });
  assert.deepEqual([id.kind, id.instance, id.roleId], ['role', 'builder-1', 'builder'], id.why);
  const env = { ...process.env, CLAUDE_CODE_SESSION_ID: 'sess-elsewhere', CLAUDE_CONFIG_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-')) };
  for (const k of Object.keys(env)) if (k.startsWith('DELIVERY_')) delete env[k];
  const r = FP.spawnInSession(roleDir, process.execPath, [path.join(__dirname, 'team-join.js'), 'register'], { env });
  assert.equal(r.status, 0, r.stderr);
  const e = R.readRoster(projectRoot).instances['builder-1'];
  assert.equal(e.session_id, 'sess-elsewhere');
  assert.equal(fs.realpathSync(e.role_dir), fs.realpathSync(roleDir));
  assert.equal(R.preparedDir(projectRoot, 'builder-1'), roleDir, 'the registration keeps the record');
  // a folder of that name anywhere else, with the same marker, is still not the instance's
  const other = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'other-')), 'builder-1');
  fs.mkdirSync(other);
  fs.copyFileSync(path.join(roleDir, '.delivery-role.json'), path.join(other, '.delivery-role.json'));
  const posed = SI.identify({ procs: FP.inSession(other) });
  assert.equal(posed.kind, 'unclear');
  assert.match(posed.why, /keeps builder-1 in .*, not here/);
  // prepared again in the default place: the record goes, and with no registration the other folder is no longer taken
  const usual = path.join(path.dirname(projectRoot), 'example-team');
  try {
    R.writeRoster(projectRoot, { instances: {}, role_dirs: R.readRoster(projectRoot).role_dirs });
    prepareRole({ projectRoot, instance: 'builder-1', teamDir: usual, pluginRoot: PLUGIN_ROOT, user: 'tester' });
    assert.equal(R.preparedDir(projectRoot, 'builder-1'), null);
    assert.equal(R.readRoster(projectRoot).role_dirs, undefined);
    assert.equal(SI.identify({ procs: FP.inSession(roleDir) }).kind, 'unclear');
    assert.equal(SI.identify({ procs: FP.inSession(path.join(usual, 'builder-1')) }).kind, 'role');
  } finally { fs.rmSync(usual, { recursive: true, force: true }); }
});

// 8yno.7: the container and virtual machine programs
const YES = 'dec-chief-of-staff-000340';
const YES_SAID = ownerSaid(['containers:allowed'], 'Yes, keep containers for these three');
// as Claude Code reads a rule: `cmd:*` is the command alone or followed by words, a trailing * any ending
const refuses = (deny, command) => deny.some((r) => {
  const m = /^Bash\((.*)\)$/.exec(r);
  if (!m) return false;
  if (m[1].endsWith(':*')) { const c = m[1].slice(0, -2); return command === c || command.startsWith(`${c} `); }
  return m[1].endsWith('*') ? command.startsWith(m[1].slice(0, -1)) : command === m[1];
});
function containerWorld({ entry, verifyRecord, add } = {}) {
  const projectRoot = scratchProjectRepo();
  const file = path.join(projectRoot, '.delivery', 'team', 'team.json');
  const set = (containers) => {
    const team = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (add && !team.roles.some((r) => r.id === add.id)) team.roles.push({ ...add, host: team.roles[0].host });
    if (containers === undefined) delete team.containers; else team.containers = containers;
    fs.writeFileSync(file, JSON.stringify(team, null, 2));
  };
  set(entry);
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const prep = (instance) => {
    const { roleDir, files } = prepareRole({ projectRoot, instance, teamDir, pluginRoot: PLUGIN_ROOT, user: 'tester', verifyRecord });
    const sf = path.join(roleDir, '.claude', 'settings.local.json');
    return { sf, files, deny: JSON.parse(fs.readFileSync(sf, 'utf8')).permissions.deny || [] };
  };
  return { set, prep };
}
const EVERY = ['chief-of-staff', 'product-manager', 'delivery-lead', 'builder-1', 'spike-researcher', 'staffing', 'progress-observer'];
const EXEMPT = ['delivery-lead', 'builder-1'];

test('containers: every role is refused each program by name and by each usual path, and not a command that only names one', () => {
  const PR = require('./prepare-role.js');
  const names = ['docker', 'docker-compose', 'podman', 'podman-compose', 'nerdctl', 'buildah', 'ctr', 'runc', 'crun', 'incus', 'lxc', 'lxd', 'kvm', 'virsh', 'virt-install', 'dockerd', 'containerd', 'qemu-system-x86_64', 'qemu-system-aarch64'];
  const dirs = ['', '/usr/bin/', '/usr/local/bin/', '/bin/', '/usr/sbin/', '/sbin/', '/snap/bin/'];
  const w = containerWorld();
  for (const role of EVERY) {
    const { deny } = w.prep(role);
    for (const d of dirs) for (const n of names) assert.ok(refuses(deny, `${d}${n} --version`), `${role}: ${d}${n}`);
    for (const fine of ['echo docker', 'grep -r podman docs', 'git log --grep=incus', 'dockerfile-lint Dockerfile', 'lxc-notes', 'bd show docker']) assert.ok(!refuses(deny, fine), `${role}: ${fine}`);
  }
  assert.ok(PR.CONTAINER_DENY.includes('Bash(docker:*)'));
});

test('containers: the owner\'s verified yes leaves the rules out for the three roles only, and taking it back brings them back', () => {
  const w = containerWorld({ entry: { record: YES }, verifyRecord: fakeVerify([YES], YES_SAID) });
  const mine = ['Bash(docker:*)', 'Bash(npm publish:*)'];
  for (const role of EVERY) assert.equal(refuses(w.prep(role).deny, 'docker ps'), !EXEMPT.includes(role), role);
  // the owner's own rules stay, with the yes and without it
  const b = w.prep('builder-1');
  const s = JSON.parse(fs.readFileSync(b.sf, 'utf8'));
  s.permissions.deny.push(...mine);
  fs.writeFileSync(b.sf, JSON.stringify(s));
  for (const r of mine) assert.ok(w.prep('builder-1').deny.includes(r), r);
  assert.ok(!refuses(w.prep('builder-1').deny, 'podman ps'));
  w.set(undefined);
  for (const role of EXEMPT) assert.ok(refuses(w.prep(role).deny, 'podman ps'), role);
  for (const r of mine) assert.ok(w.prep('builder-1').deny.includes(r), r);
});

test('containers: a Reality Checker keeps them on the yes, and is refused without it', () => {
  const w = containerWorld({ entry: { record: YES }, verifyRecord: fakeVerify([YES], YES_SAID), add: { id: 'reality-checker', brief: 'delivery/reality-checker', host: 'pc', model: 'sonnet' } });
  assert.ok(!refuses(w.prep('reality-checker').deny, 'docker ps'));
  w.set(undefined);
  assert.ok(refuses(w.prep('reality-checker').deny, 'docker ps'));
});

test('containers: a yes without a record, with a false one, or written by hand is not believed', () => {
  const said = ownerSaid(['containers:allowed'], 'No, do not keep containers for them');
  const cases = [
    [true, fakeVerify([YES], YES_SAID), 'a bare yes'],
    [{}, fakeVerify([YES], YES_SAID), 'no record'],
    [{ record: 'yes' }, fakeVerify([YES], YES_SAID), 'not an id'],
    [{ record: YES }, fakeVerify([]), 'does not verify'],
    [{ record: YES }, fakeVerify([YES], ownerSaid(['containers:no'], 'Yes, keep containers')), 'another label'],
    [{ record: YES }, fakeVerify([YES], said), 'the owner said no'],
    [{ record: YES }, fakeVerify([YES], { ok: true, chain: [{ kind: 'record', quote: 'Yes, keep containers', scope: { beads: [], labels: ['containers:allowed'], initiatives: [] } }, { kind: 'input', source: 'agent', text: 'Yes, keep containers' }] }), 'labelled, and no words of the owner'],
    [{ record: YES }, fakeVerify([YES], { ...YES_SAID, notes: ['superseded by dec-chief-of-staff-000999'] }), 'replaced by a later decision'],
  ];
  for (const [entry, verifyRecord, what] of cases) {
    const w = containerWorld({ entry, verifyRecord });
    for (const role of EXEMPT) {
      const r = w.prep(role);
      assert.ok(refuses(r.deny, 'docker ps'), `${what}: ${role}`);
      assert.ok(r.files.some((f) => /^warning: container programs stay refused: /.test(f)), `${what}: ${r.files.join('\n')}`);
    }
  }
});

test('containers: one team\'s yes leaves another team its rules', () => {
  const verifyRecord = fakeVerify([YES], YES_SAID);
  const allowed = containerWorld({ entry: { record: YES }, verifyRecord });
  const other = containerWorld({ verifyRecord });
  assert.ok(!refuses(allowed.prep('builder-1').deny, 'docker ps'));
  assert.ok(refuses(other.prep('builder-1').deny, 'docker ps'));
});

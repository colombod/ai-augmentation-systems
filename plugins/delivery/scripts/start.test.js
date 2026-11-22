// scripts/start.test.js — start.js end to end, as a separate process, with a fake bd and a fake claude
// on a PATH that holds nothing else, so every prerequisite can be present or missing on purpose.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const { validateManifest, expandInstances } = require('./lib/manifest.js');

const START = path.join(__dirname, 'start.js');
const FAKE_BD = path.join(__dirname, 'testing', 'fake-bd.js');
const FAKE_PLUGIN_INSTALL = path.join(__dirname, 'testing', 'fake-plugin-install.js');
const mk = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const GIT = cp.execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();

// A PATH directory with exactly the tools asked for.
// systemctl is always a fake: --check reads the user services' task limits (lib/service-limits.js), and
// the host's own systemctl would make a case depend on the services of the machine it runs on. units:
// { name: 'TasksMax=..\nTasksCurrent=..' }, none by default.
function bin({ bd = true, claude = '2.1.300 (Claude Code)', git = true, uv = 'uv 0.14.0 (fake)', units = {} } = {}) {
  const dir = mk('start-bin-');
  // printf takes the properties as its format, so each \n in them is a line break
  const show = Object.entries(units).map(([u, props]) => `  *${u}) printf ${JSON.stringify(`${props}\\n`)} ;;`).join('\n');
  fs.writeFileSync(path.join(dir, 'systemctl'), `#!/bin/sh\n[ -n "$SYSTEMCTL_LOG" ] && echo "$*" >> "$SYSTEMCTL_LOG"\ncase "$*" in\n  *is-enabled*) [ -n "$SD_DORMANT" ] && { echo disabled; exit 1; } ;;\n  *is-active*) [ -n "$SD_DORMANT" ] && { echo inactive; exit 3; } ;;\n  *list-units*) printf "${Object.keys(units).map((u) => `${u} loaded active running x\\n`).join('')}" ;;\n${show}\n  *) : ;;\nesac\nexit 0\n`, { mode: 0o755 });
  fs.symlinkSync(process.execPath, path.join(dir, 'node'));
  if (git) fs.symlinkSync(GIT, path.join(dir, 'git'));
  if (bd) fs.writeFileSync(path.join(dir, 'bd'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_BD}" "$@"\n`, { mode: 0o755 });
  if (uv !== null) fs.writeFileSync(path.join(dir, 'uv'), `#!/bin/sh\necho "${uv}"\n`, { mode: 0o755 });
  // `claude plugin install` records the install for the folder it runs in, as Claude Code does (plain setup installs per folder)
  if (claude !== null) fs.writeFileSync(path.join(dir, 'claude'), `#!/bin/sh\nif [ "$1" = plugin ] && [ "$2" = install ]; then exec "${process.execPath}" "${FAKE_PLUGIN_INSTALL}" "$@"; fi\necho "${claude}"\n`, { mode: 0o755 });
  return dir;
}

function claudeConfig({ installed = true, enabled = true, version = '99.0.0' } = {}) {
  const dir = mk('start-cfg-');
  if (installed !== null) {
    fs.mkdirSync(path.join(dir, 'plugins'));
    const plugins = installed ? { 'delivery@ai-augmentation-systems': [{ scope: 'user', installPath: '/x', version }] } : {};
    fs.writeFileSync(path.join(dir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins }));
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'delivery@ai-augmentation-systems': enabled } }));
  }
  return dir;
}

// start.js as the owner's shell runs it: a real child process with an environment built here. A child of this suite
// runs inside the suite's sandbox, where whether a session made that sandbox cannot be read, so a run from outside
// any session is not established and no role folder is prepared (lib/session-identity.js hidden; fifth finding of the
// review of 0.65.24). So the child is a test file written here that runs start.js's main, as start.js does when it
// is the program, after giving the processes above it as a shell's with no session (testing/fake-procs.js): the one
// way a test stands for them, honoured only while node runs a test file, never by a variable.
const AS_SHELL = (() => {
  const f = path.join(mk('start-shell-'), 'start-as-shell.test.js');
  fs.writeFileSync(f, [
    `require(${JSON.stringify(path.join(__dirname, 'lib', 'session-identity.js'))}).useProcsForTests(require(${JSON.stringify(path.join(__dirname, 'testing', 'fake-procs.js'))}).noSession());`,
    `Promise.resolve(require(${JSON.stringify(START)}).main(process.argv.slice(2))).then((c) => { process.exitCode = c; });`,
    ''].join('\n'));
  return f;
})();

function start(args, { path: binDir = bin(), config = claudeConfig(), cwd, env: extra = {} } = {}) {
  const env = {
    ...extra,
    // this environment is built from nothing, so the seal's mark is carried over by hand: without it a
    // --keep-alive here would register its scratch units with a real service directory
    ...(process.env.DELIVERY_SEAL_ACTIVE ? { DELIVERY_SEAL_ACTIVE: process.env.DELIVERY_SEAL_ACTIVE } : {}),
    ...(process.env.DELIVERY_UNSEALED_TEST_RUN ? { DELIVERY_UNSEALED_TEST_RUN: process.env.DELIVERY_UNSEALED_TEST_RUN } : {}),
    PATH: `${binDir}${path.delimiter}/bin`, HOME: extra.HOME || os.tmpdir(), CLAUDE_CONFIG_DIR: config, BD_FAKE_STORE: extra.BD_FAKE_STORE || path.join(mk('start-bd-'), 'store.json'),
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test',
  };
  const r = cp.spawnSync(process.execPath, [AS_SHELL, ...args], { env, cwd: cwd || os.tmpdir(), encoding: 'utf8' });
  return { status: r.status, out: r.stdout + r.stderr };
}

function productRepo() {
  const dir = mk('start-product-');
  const g = (...a) => cp.execFileSync(GIT, a, { cwd: dir, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' } });
  g('init', '-q', '-b', 'main');
  g('commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}

const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const manifestOf = (root) => ({ team: readJson(path.join(root, '.delivery/team/team.json')), hosts: readJson(path.join(root, '.delivery/team/hosts.json')) });

test('--check: everything present passes and exits 0', () => {
  const r = start(['--check']);
  assert.equal(r.status, 0, r.out);
  for (const name of ['node', 'git', 'bd (beads)', 'claude (Claude Code)', 'delivery plugin']) assert.match(r.out, new RegExp(`\\[pass\\] ${name.replace(/[()]/g, '\\$&')}:`));
  assert.match(r.out, /bd version 0\.0\.0-fake/);
  assert.match(r.out, /All hard prerequisites are met\./);
});

test('--check: missing bd and an old claude are hard failures with a fix; exit 1', () => {
  const r = start(['--check'], { path: bin({ bd: false, claude: '2.1.100 (Claude Code)' }) });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /\[FAIL\] bd \(beads\): not found on PATH\. Fix: install beads/);
  assert.match(r.out, /\[FAIL\] claude \(Claude Code\): 2\.1\.100 is older than 2\.1\.224.*Fix: run `claude update`/);
  assert.match(r.out, /2 hard prerequisite\(s\) missing: bd \(beads\), claude \(Claude Code\)\./);
});

test('--check: uv is a hard prerequisite: present it passes with its version, missing it fails with the install line; exit 1', () => {
  const ok = start(['--check']);
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /\[pass\] uv: uv 0\.14\.0 \(fake\)\n/);
  const r = start(['--check'], { path: bin({ uv: null }) });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /\[FAIL\] uv: not found on PATH\. Fix: install uv: curl -LsSf https:\/\/astral\.sh\/uv\/install\.sh \| sh \(other ways: https:\/\/docs\.astral\.sh\/uv\/getting-started\/installation\/\)/);
  assert.match(r.out, /1 hard prerequisite\(s\) missing: uv\./);
});

test('start: with no uv, plain setup stops naming uv before anything is written; with uv it sets up the team as before', () => {
  const base = mk('start-uv-');
  const r = start(['--project', path.join(base, 'acme'), '--host', 'laptop'], { path: bin({ uv: null }) });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /delivery start: refused: uv is missing \(not found on PATH\), and the delivery plugin needs it\. Nothing was written\. Fix: install uv: curl -LsSf https:\/\/astral\.sh\/uv\/install\.sh \| sh/);
  assert.deepEqual(fs.readdirSync(base), [], 'no project folder, team.json, .beads or role folder');
  // a dry run writes nothing anyway: it is not refused, it says a real run would stop
  const dry = start(['--project', path.join(base, 'acme'), '--host', 'laptop', '--dry-run'], { path: bin({ uv: null }) });
  assert.equal(dry.status, 0, dry.out);
  assert.match(dry.out, /uv is missing \(not found on PATH\): a real run would stop here and write nothing\. Fix: install uv/);
  assert.match(dry.out, /would run bd init/);
  assert.deepEqual(fs.readdirSync(base), []);
  const again = start(['--project', path.join(base, 'acme'), '--host', 'laptop']);
  assert.equal(again.status, 0, again.out);
  assert.ok(fs.existsSync(path.join(base, 'acme', '.delivery', 'team', 'team.json')));
  assert.ok(fs.existsSync(path.join(base, 'acme', '.beads')));
  assert.ok(fs.existsSync(path.join(base, 'acme-team', 'chief-of-staff', '.delivery-role.json')));
});

test('--check: claude missing fails; an unreadable claude version and an unknown plugin state are not hard', () => {
  assert.match(start(['--check'], { path: bin({ claude: null }) }).out, /\[FAIL\] claude \(Claude Code\): not found on PATH/);
  const r = start(['--check'], { path: bin({ claude: 'something else' }), config: claudeConfig({ installed: null }) });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /\[\?\?\?\?\] claude \(Claude Code\): `claude --version` could not be read\. Fix: verify manually/);
  assert.match(r.out, /\[\?\?\?\?\] delivery plugin: no readable plugins\/installed_plugins\.json/);
});

test('--check: plugin not installed, disabled or older is a warning; --project without a remote warns', () => {
  assert.match(start(['--check'], { config: claudeConfig({ installed: false }) }).out, /\[warn\] delivery plugin: not listed as installed\. Fix: install it for this folder only: claude plugin install delivery@ai-augmentation-systems --scope local \(--scope project shares it with everyone who uses the folder; --scope user installs it for every project on this machine\)/);
  assert.match(start(['--check'], { config: claudeConfig({ enabled: false }) }).out, /\[warn\] delivery plugin: installed \(99\.0\.0\) but disabled/);
  assert.match(start(['--check'], { config: claudeConfig({ version: '0.0.1' }) }).out, /\[warn\] delivery plugin: installed 0\.0\.1 is older than this copy/);
  const r = start(['--check', '--project', productRepo()]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /\[warn\] project repo remote: no origin remote/);
});

test('start: names the product\'s test command for any language (the reviewer runs it on each pull request)', () => {
  for (const [file, want] of [['go.mod', /product tests: `go test \.\/\.\.\.` \(detected: Go\)/], ['App.sln', /product tests: `dotnet test` \(detected: \.NET\)/]]) {
    const repo = productRepo();
    fs.writeFileSync(path.join(repo, file), '');
    const r = start(['--project', path.join(mk('start-tc-'), 'acme'), '--host', 'laptop', '--product-repo', repo, '--dry-run']);
    assert.match(r.out, want, r.out);
  }
});

test('start: the team\'s permission mode is kept across runs unless --permission-mode changes it', () => {
  const base = mk('start-mode-');
  const project = path.join(base, 'acme');
  assert.equal(start(['--project', project, '--host', 'laptop']).status, 0);
  assert.equal(manifestOf(project).team.permission_mode, 'auto');
  assert.equal(start(['--project', project, '--host', 'laptop', '--permission-mode', 'acceptEdits']).status, 0);
  assert.equal(manifestOf(project).team.permission_mode, 'acceptEdits');
  const again = start(['--project', project, '--host', 'laptop']);
  assert.equal(manifestOf(project).team.permission_mode, 'acceptEdits', 'a run without the flag keeps the recorded mode');
  assert.ok(again.out.includes('--permission-mode acceptEdits'), again.out);
});

test('--dry-run prints the plan and writes nothing', () => {
  const base = mk('start-dry-');
  const project = path.join(base, 'acme');
  const r = start(['--project', project, '--host', 'laptop', '--product-repo', productRepo(), '--dry-run']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /would create .*acme and run git init/);
  assert.match(r.out, /would write \.delivery\/team\/team\.json and \.delivery\/team\/hosts\.json: preset minimal, models balanced, host "laptop", prefix "acme"/);
  assert.match(r.out, /would run bd init --prefix acme/);
  assert.match(r.out, /builder: would prepare \(sonnet, product worktree on team\/builder\)/);
  // an empty product has no test setup: said at start, with the one-line fix
  assert.match(r.out, /product tests: not known: no test setup found in the repository root\.\n {4}Set it once \(the Delivery Manager or the owner\): team-role\.js set-test-command '<command>'/);
  assert.deepEqual(fs.readdirSync(base), []);
});

test('minimal preset: a valid manifest, four prepared roles, BEADS_DIR, a builder worktree, start commands', () => {
  const base = mk('start-min-');
  const project = path.join(base, 'acme');
  const r = start(['--project', project, '--host', 'laptop', '--product-repo', productRepo(), '--permission-mode', 'acceptEdits']);
  assert.equal(r.status, 0, r.out);
  const { team, hosts } = manifestOf(project);
  assert.deepEqual(validateManifest(team, hosts), []);
  assert.deepEqual(expandInstances(team).map((i) => i.instance), ['chief-of-staff', 'product-manager', 'delivery-lead', 'builder']);
  assert.equal(team.prefix, 'acme');
  // the watchdog resumes each session in this mode (a resumed session does not keep its own)
  assert.equal(team.permission_mode, 'acceptEdits');
  assert.ok(fs.existsSync(path.join(project, '.beads')));
  assert.match(r.out, /manifest: committed \([0-9a-f]+\)/);
  for (const i of ['chief-of-staff', 'product-manager', 'delivery-lead', 'builder']) {
    const dir = path.join(base, 'acme-team', i);
    assert.equal(readJson(path.join(dir, '.delivery-role.json')).instance, i);
    assert.equal(readJson(path.join(dir, '.claude', 'settings.local.json')).env.BEADS_DIR, path.join(project, '.beads'));
    assert.ok(fs.existsSync(path.join(dir, 'project', '.delivery', 'team', 'team.json')), `${i} clone carries the committed manifest`);
    assert.ok(r.out.includes(`cd ${dir} && claude --permission-mode acceptEdits --name ${i}@acme`), r.out);
  }
  assert.ok(fs.existsSync(path.join(base, 'acme-team', 'builder', 'product', '.git')));
  assert.ok(r.out.indexOf('--name chief-of-staff@acme') < r.out.indexOf('--name builder@acme'), 'the Chief of Staff starts first');
  assert.match(r.out, /Open the Chief of Staff session and talk to it/);
});

// Session names are machine-wide: two teams on one host that both name a session "chief-of-staff"
// share it, and a scratch team's join report reached another team's Chief of Staff. Each session is
// named <instance>@<team>, from the team's bead prefix, trimmed of a trailing "-".
test('two teams on one host: the same roles get distinct session names, from each team\'s prefix', () => {
  const base = mk('start-two-teams-');
  const a = start(['--project', path.join(base, 'alpha'), '--host', 'laptop', '--prefix', 'alpha']);
  const b = start(['--project', path.join(base, 'beta'), '--host', 'laptop', '--prefix', 'beta']);
  assert.equal(a.status, 0, a.out);
  assert.equal(b.status, 0, b.out);
  const names = (r) => [...r.out.matchAll(/ --name (\S+)/g)].map((m) => m[1]);
  assert.deepEqual(names(a), ['chief-of-staff@alpha', 'product-manager@alpha', 'delivery-lead@alpha', 'builder@alpha']);
  assert.deepEqual(names(b), ['chief-of-staff@beta', 'product-manager@beta', 'delivery-lead@beta', 'builder@beta']);
  assert.equal(names(a).filter((n) => names(b).includes(n)).length, 0, 'no session name is shared between the teams');
  const { sessionName } = require('./lib/session-name.js');
  assert.equal(sessionName('builder', 'delivery-plugin-planning-'), 'builder@delivery-plugin-planning');
  assert.equal(sessionName('builder', ''), 'builder', 'no prefix: nothing to qualify the name with');
});

test('full preset: nine instances, the Reality Checker and the Technical Writer among them, and a valid manifest', () => {
  const base = mk('start-full-');
  const project = path.join(base, 'shop');
  const r = start(['--project', project, '--host', 'box', '--preset', 'full', '--prefix', 'sh', '--runner', 'superpowers']);
  assert.equal(r.status, 0, r.out);
  const { team, hosts } = manifestOf(project);
  assert.deepEqual(validateManifest(team, hosts), []);
  assert.equal(team.prefix, 'sh');
  assert.equal(team.roles.find((x) => x.id === 'builder').runner, 'superpowers');
  const ids = expandInstances(team).map((i) => i.instance);
  assert.deepEqual(ids.slice().sort(), ['builder', 'chief-of-staff', 'delivery-lead', 'product-manager', 'progress-observer', 'reality-checker', 'spike-researcher', 'staffing', 'tech-writer']);
  for (const i of ids) assert.ok(fs.existsSync(path.join(base, 'shop-team', i, '.delivery-role.json')), i);
  assert.match(r.out, /no product worktree/);
  // auto by default (team rule 0: the operator is not the team's approver)
  assert.match(r.out, /claude --permission-mode auto --name chief-of-staff@sh\n/);
  assert.match(r.out, /--permission-mode auto: the sessions run without asking you to approve each step/);
});

test('--permission-mode default is still available and prints no flag', () => {
  const project = path.join(mk('start-default-mode-'), 'acme');
  const r = start(['--project', project, '--host', 'laptop', '--permission-mode', 'default']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /cd \S+ && claude --name chief-of-staff@acme\n/);
  assert.doesNotMatch(r.out, /claude --permission-mode/);
  assert.match(r.out, /--permission-mode default: each session uses your own Claude Code default and may ask you/);
});

test('a second run changes nothing; it prepares only a missing role', () => {
  const base = mk('start-idem-');
  const project = path.join(base, 'acme');
  assert.equal(start(['--project', project, '--host', 'laptop']).status, 0);
  const before = fs.readFileSync(path.join(project, '.delivery/team/team.json'), 'utf8');
  const again = start(['--project', project, '--host', 'other', '--preset', 'full']);
  assert.equal(again.status, 0, again.out);
  assert.match(again.out, /keeping the existing/);
  assert.match(again.out, /beads: database present/);
  assert.equal((again.out.match(/already prepared/g) || []).length, 4);
  assert.equal(fs.readFileSync(path.join(project, '.delivery/team/team.json'), 'utf8'), before);
  fs.rmSync(path.join(base, 'acme-team', 'delivery-lead'), { recursive: true, force: true });
  const third = start(['--project', project]);
  assert.match(third.out, /delivery-lead: prepared/);
  assert.equal((third.out.match(/already prepared/g) || []).length, 3);
});

test('an existing manifest is never overwritten; an invalid one or a half one is refused', () => {
  const base = mk('start-exist-');
  const project = path.join(base, 'acme');
  fs.mkdirSync(path.join(project, '.delivery', 'team'), { recursive: true });
  cp.execFileSync(GIT, ['init', '-q'], { cwd: project });
  const team = { project: 'acme', prefix: 'zz', bd_host: 'h', roles: [{ id: 'chief-of-staff', brief: 'delivery/chief-of-staff', host: 'h', model: 'haiku', steward: true }] };
  const teamText = `${JSON.stringify(team)}\n`;
  fs.writeFileSync(path.join(project, '.delivery/team/team.json'), teamText);
  fs.writeFileSync(path.join(project, '.delivery/team/hosts.json'), JSON.stringify({ hosts: { h: { kind: 'pc' } } }));
  const r = start(['--project', project, '--preset', 'full', '--dry-run']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /keeping the existing .*1 instance\(s\)/);
  assert.match(r.out, /would run bd init --prefix zz/);
  assert.equal(fs.readFileSync(path.join(project, '.delivery/team/team.json'), 'utf8'), teamText);
  fs.writeFileSync(path.join(project, '.delivery/team/team.json'), JSON.stringify({ ...team, roles: [{ ...team.roles[0], model: ' ' }] }));
  const bad = start(['--project', project]);
  assert.equal(bad.status, 1);
  // A4: any model string is accepted; an empty one is invalid
  assert.match(bad.out, /manifest: invalid:\n.*invalid "model"/);
  fs.rmSync(path.join(project, '.delivery/team/hosts.json'));
  const half = start(['--project', project]);
  assert.equal(half.status, 1);
  assert.match(half.out, /refused: \.delivery\/team\/hosts\.json is missing/);
});

test('plain start: no bd exits non-zero', () => {
  const base = mk('start-nobd-');
  const project = path.join(base, 'acme');
  const r = start(['--project', project, '--host', 'laptop'], { path: bin({ bd: false }) });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /delivery start: not finished: bd is missing \(not found on PATH\), so the team has no work tracker\. The role folders are prepared\. Fix: install beads/);
  assert.doesNotMatch(r.out, /Start each session|\/delivery:team join/, 'no success summary');
  assert.match(r.out, /beads: skipped: bd is not on PATH\. Install it \(docs\/quickstart\.md, "Setting up beads"\), then run start\.js again/);
  assert.ok(!fs.existsSync(path.join(project, '.beads')));
  const settings = readJson(path.join(base, 'acme-team', 'builder', '.claude', 'settings.local.json'));
  assert.equal(settings.env.BEADS_DIR, undefined);
});

test('a product repo URL is cloned next to the project; the manifest does not carry it (A4)', () => {
  const base = mk('start-url-');
  const project = path.join(base, 'acme');
  const url = `file://${productRepo()}`;
  const r = start(['--project', project, '--host', 'laptop', '--product-repo', url]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /clone file:\/\/.* into .*acme-product/);
  assert.ok(fs.existsSync(path.join(base, 'acme-product', '.git')));
  assert.equal(manifestOf(project).team.product_repo, undefined);
  assert.ok(fs.existsSync(path.join(base, 'acme-team', 'builder', 'product', '.git')));
});

test('usage errors exit 2', () => {
  assert.equal(start(['--project', mk('x-'), '--preset', 'huge']).status, 2);
  assert.equal(start(['--project', mk('x-'), '--permission-mode', 'yolo']).status, 2);
  assert.equal(start(['--bogus', '1']).status, 2);
  assert.equal(start([]).status, 2);
});

test('A5: --models presets set every role\'s model and the builders\' large-bead model in the generated team.json', () => {
  const { MODEL_PRESETS, buildManifest } = require('./start.js');
  const models = (preset) => Object.fromEntries(buildManifest({ project: 'acme', prefix: 'acme', host: 'h', preset: 'full', runner: 'plain', models: preset }).team.roles.map((r) => [r.id, r.model]));
  assert.deepEqual(models('balanced'), { 'chief-of-staff': 'opus', staffing: 'sonnet', 'product-manager': 'opus', 'delivery-lead': 'sonnet', 'progress-observer': 'haiku', 'spike-researcher': 'sonnet', 'reality-checker': 'sonnet', 'tech-writer': 'sonnet', builder: 'sonnet' });
  assert.deepEqual(models('quality'), { 'chief-of-staff': 'opus', staffing: 'sonnet', 'product-manager': 'opus', 'delivery-lead': 'opus', 'progress-observer': 'haiku', 'spike-researcher': 'sonnet', 'reality-checker': 'sonnet', 'tech-writer': 'sonnet', builder: 'sonnet' });
  assert.deepEqual(models('economy'), { 'chief-of-staff': 'sonnet', staffing: 'haiku', 'product-manager': 'sonnet', 'delivery-lead': 'sonnet', 'progress-observer': 'haiku', 'spike-researcher': 'sonnet', 'reality-checker': 'sonnet', 'tech-writer': 'sonnet', builder: 'sonnet' });
  const builder = (preset) => buildManifest({ project: 'acme', prefix: 'acme', host: 'h', preset: 'minimal', runner: 'plain', models: preset }).team.roles.find((r) => r.id === 'builder');
  assert.equal(builder('quality').large_model, 'opus');
  assert.equal(builder('economy').large_model, 'sonnet');
  assert.ok(Object.keys(MODEL_PRESETS).length === 3);
  assert.equal(start(['--project', mk('x-'), '--models', 'cheap']).status, 2);
  const project = path.join(mk('start-models-'), 'acme');
  const r = start(['--project', project, '--host', 'laptop', '--models', 'economy', '--dry-run']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /preset minimal, models economy/);
});

test('final M1: a manifest left uncommitted by a refused run is committed by the next run', () => {
  const project = path.join(mk('start-m1-'), 'acme');
  const bad = start(['--project', project, '--host', 'laptop', '--product-repo', '/nonexistent']);
  assert.equal(bad.status, 1, bad.out);
  assert.match(bad.out, /refused: \/nonexistent is not a git checkout/);
  const git = (...a) => cp.execFileSync(GIT, a, { cwd: project, encoding: 'utf8' });
  assert.match(git('status', '--porcelain'), /\?\? \.delivery\//, 'the refused run left the manifest uncommitted');
  const ok = start(['--project', project, '--host', 'laptop']);
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /manifest: committed/);
  assert.equal(git('status', '--porcelain', '--', '.delivery/team/team.json', '.delivery/team/hosts.json'), '');
});

test('final M2: a --product-repo value starting with - is a path, refused cleanly, never a git option', () => {
  const project = path.join(mk('start-m2-'), 'acme');
  const r = start(['--project', project, '--host', 'laptop', '--product-repo', '-uupload-pack=touch /tmp/pwned']);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /is not a git checkout/);
  // a URL-shaped value that starts with - reaches git clone only after --, so it is a repository, not an option
  const r2 = start(['--project', path.join(mk('start-m2b-'), 'acme'), '--host', 'laptop', '--product-repo', '-uupload@x:y']);
  assert.equal(r2.status, 1, r2.out);
  assert.match(r2.out, /clone -uupload@x:y into/);
  assert.match(r2.out, /clone failed/);
});

test('final I3: after bd is installed and .beads exists, a re-run re-prepares the roles so each gets BEADS_DIR', () => {
  const project = path.join(mk('start-i3-'), 'acme');
  const first = start(['--project', project, '--host', 'laptop'], { path: bin({ bd: false }) });
  assert.equal(first.status, 1, first.out);
  assert.match(first.out, /then run start\.js again: it sets up beads and re-prepares the roles/);
  const teamDir = path.join(path.dirname(project), 'acme-team');
  const envOf = (i) => readJson(path.join(teamDir, i, '.claude', 'settings.local.json')).env;
  assert.equal(envOf('chief-of-staff').BEADS_DIR, undefined);
  fs.mkdirSync(path.join(project, '.beads')); // bd init ran
  const again = start(['--project', project, '--host', 'laptop']);
  assert.equal(again.status, 0, again.out);
  assert.match(again.out, /chief-of-staff: re-prepared for BEADS_DIR/);
  for (const i of ['chief-of-staff', 'product-manager', 'delivery-lead', 'builder']) assert.equal(envOf(i).BEADS_DIR, path.join(project, '.beads'), i);
  assert.match(start(['--project', project, '--host', 'laptop']).out, /chief-of-staff: already prepared/);
});

test('final M6: an unknown model name is a warning in start.js output, not a refusal', () => {
  const project = path.join(mk('start-m6-'), 'acme');
  assert.equal(start(['--project', project, '--host', 'laptop']).status, 0);
  const file = path.join(project, '.delivery/team/team.json');
  const team = readJson(file);
  team.roles[0].model = 'claude-opus-9';
  fs.writeFileSync(file, JSON.stringify(team));
  const r = start(['--project', project, '--host', 'laptop']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /manifest: warning: team.json: role "chief-of-staff" has model "claude-opus-9"/);
  assert.match(r.out, /manifest: committed/, 'the hand edit is committed too');
});

// ---- beads setup: Windows and sync (docs/quickstart.md, "Setting up beads") ----

const { checkPrerequisites } = require('./start.js');

// A PATH for checkPrerequisites run in this process: bd that works or fails, and a reg that
// answers the Smart App Control query with a given DWORD (null: no reg at all).
function winBin({ bd = 'blocked', sac = 1 } = {}) {
  const dir = bin({ bd: bd === 'ok' });
  if (bd === 'blocked') fs.writeFileSync(path.join(dir, 'bd'), '#!/bin/sh\necho "An Application Control policy has blocked this file." >&2\nexit 1\n', { mode: 0o755 });
  if (bd === 'missing') fs.rmSync(path.join(dir, 'bd'), { force: true });
  if (sac !== null) {
    fs.writeFileSync(path.join(dir, 'reg'), `#!/bin/sh\nprintf '\\nHKEY_LOCAL_MACHINE\\\\SYSTEM\\\\CurrentControlSet\\\\Control\\\\CI\\\\Policy\\n    VerifiedAndReputablePolicyState    REG_DWORD    0x${sac}\\n\\n'\n`, { mode: 0o755 });
  }
  return dir;
}
const bdRow = (rows) => rows.find((r) => r.name === 'bd (beads)');
const check = (dir, platform = 'win32') => checkPrerequisites({ env: { PATH: `${dir}${path.delimiter}/bin`, HOME: os.tmpdir(), CLAUDE_CONFIG_DIR: claudeConfig(), BD_FAKE_STORE: path.join(mk('start-bd-'), 's.json') }, platform });

test('--check on Windows: Smart App Control on or in evaluation names the block and recommends WSL2', () => {
  for (const [sac, word] of [[1, 'on'], [2, 'in evaluation mode']]) {
    const r = bdRow(check(winBin({ sac })));
    assert.equal(r.status, 'fail');
    assert.equal(r.hard, true);
    assert.match(r.detail, new RegExp(`Smart App Control is ${word}, and it blocks unsigned programs such as bd\\.exe`));
    assert.match(r.detail, /An Application Control policy has blocked this file/);
    assert.match(r.fix, /^run the team inside WSL2 and install the Linux bd there/);
    assert.match(r.fix, /turn Smart App Control off \(machine-wide; it can be turned back on only on Windows 11 25H2/);
  }
});

test('--check on Windows: Smart App Control off or unreadable offers the installer, not the Smart App Control advice', () => {
  for (const [sac, word] of [[0, 'off'], [null, 'unknown']]) {
    const r = bdRow(check(winBin({ bd: 'missing', sac })));
    assert.equal(r.status, 'fail');
    assert.match(r.detail, new RegExp(`^not found on PATH; Smart App Control is ${word}$`));
    assert.match(r.fix, /checksum-verified PowerShell installer/);
    assert.doesNotMatch(r.fix, /turn Smart App Control off/);
  }
});

test('--check on Windows: a bd that runs passes and the Smart App Control state is not consulted', () => {
  const dir = winBin({ bd: 'ok', sac: 1 });
  const rows = check(dir);
  assert.equal(bdRow(rows).status, 'pass');
  assert.doesNotMatch(JSON.stringify(rows), /Smart App Control/);
  assert.match(rows.find((r) => r.name === 'platform').fix, /run the team inside WSL2/);
  assert.equal(check(dir, 'freebsd').find((r) => r.name === 'platform').fix, 'run the team on macOS or Linux');
});

test('--check off Windows: a failing bd keeps the plain install advice', () => {
  const r = bdRow(check(winBin({ bd: 'missing', sac: 1 }), 'linux'));
  assert.equal(r.detail, 'not found on PATH');
  assert.doesNotMatch(r.fix, /Smart App Control|WSL2/);
});

function beadsProject() {
  const root = productRepo();
  fs.mkdirSync(path.join(root, '.beads'));
  return root;
}
const syncLine = (out) => (out.split('\n').find((l) => l.includes('beads sync')) || '').trim();

test('--check: a beads database with no sync remote warns that its issues live on one machine', () => {
  const r = start(['--check', '--project', beadsProject()]);
  assert.equal(r.status, 0, r.out);
  assert.match(syncLine(r.out), /^\[warn\] beads sync: no sync remote: these issues exist on this machine only.*Fix: in the project repo: `bd dolt remote add origin <its private git URL>`, then `bd dolt push`/);
});

test('--check: a beads sync remote passes; an unreadable answer is unknown; no .beads, no row', () => {
  const remotes = JSON.stringify([{ name: 'origin', url: 'git+https://example.test/acme/planning.git', status: 'ok' }]);
  assert.equal(syncLine(start(['--check', '--project', beadsProject()], { env: { BD_FAKE_DOLT_REMOTES: remotes } }).out),
    '[pass] beads sync: origin git+https://example.test/acme/planning.git');
  assert.match(syncLine(start(['--check', '--project', beadsProject()], { env: { BD_FAKE_DOLT_REMOTES: 'fail' } }).out),
    /^\[\?\?\?\?\] beads sync: `bd dolt remote list --json` could not be read: fake-bd: dolt remote list failed/);
  assert.equal(syncLine(start(['--check', '--project', productRepo()]).out), '');
});

test('--check --project reads that project\'s tracker, never the one the caller\'s BEADS variables name', () => {
  const project = beadsProject();
  const own = beadsProject();
  const issue = (id) => ({ id, title: id, type: 'task', status: 'open' });
  const store = (root, ids) => fs.writeFileSync(path.join(root, '.beads', 'fake-store.json'), JSON.stringify({ issues: Object.fromEntries(ids.map((i) => [i, issue(i)])), deps: [] }));
  store(project, ['x-1']);
  store(own, ['y-1', 'y-2', 'y-3']);
  const binDir = bin();
  const log = path.join(mk('start-bdlog-'), 'env.log');
  fs.writeFileSync(path.join(binDir, 'bd'), `#!/bin/sh\necho "$1 DIR=$BEADS_DIR DB=$BEADS_DB ACTOR=$BEADS_ACTOR" >> "${log}"\nexec "${process.execPath}" "${FAKE_BD}" "$@"\n`, { mode: 0o755 });
  const r = start(['--check', '--project', project], { path: binDir, env: { BD_FAKE_STORE: 'beads-dir', BEADS_DIR: path.join(own, '.beads'), BEADS_DB: path.join(own, '.beads', 'db'), BEADS_ACTOR: 'someone' } });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, new RegExp(`\\[pass\\] beads issues: 1 issue in ${path.join(project, '.beads')}`));
  const calls = fs.readFileSync(log, 'utf8').split('\n').filter((l) => /^(list|dolt) /.test(l));
  assert.deepEqual(calls, ['list DIR= DB= ACTOR=', 'dolt DIR= DB= ACTOR=']);
});

// ---- beads set up by start.js for any project, on any machine ----

const { doltUrlOf } = require('./start.js');
const fakeCfg = (root) => { const f = path.join(root, '.beads', 'fake-config.json'); return fs.existsSync(f) ? readJson(f) : null; };
function projectWithOrigin() {
  const root = productRepo();
  const bare = mk('start-origin-');
  cp.execFileSync(GIT, ['init', '-q', '--bare', bare]);
  cp.execFileSync(GIT, ['remote', 'add', 'origin', bare], { cwd: root });
  return { root, bare };
}
const scaffold = (root, opts = {}) => start(['--project', root, '--host', 'laptop'], opts);

test('doltUrlOf: https, scp-style ssh, ssh, absolute paths and git+ URLs; anything else is null', () => {
  assert.equal(doltUrlOf('https://github.com/acme/plan.git'), 'git+https://github.com/acme/plan.git');
  assert.equal(doltUrlOf('git@github.com:acme/plan.git'), 'git+ssh://git@github.com/acme/plan.git');
  assert.equal(doltUrlOf('ssh://git@gitea.local:2222/acme/plan.git'), 'git+ssh://git@gitea.local:2222/acme/plan.git');
  assert.equal(doltUrlOf('/srv/git/plan.git'), 'git+file:///srv/git/plan.git');
  assert.equal(doltUrlOf('git+https://x.test/a.git'), 'git+https://x.test/a.git');
  assert.equal(doltUrlOf('relative/dir'), null);
});

test('start: a new project with an origin gets beads, the origin as sync remote, and a publish', () => {
  const { root, bare } = projectWithOrigin();
  const r = scaffold(root);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /beads: run bd init --prefix /);
  assert.match(r.out, new RegExp(`beads: set the sync remote to the project repo \\(git\\+file://${bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`));
  assert.match(r.out, /beads: issues published to the project repo/);
  const cfg = fakeCfg(root);
  assert.deepEqual(cfg.remotes.map((x) => x.url), [`git+file://${bare}`]);
  assert.equal(cfg.pushes, 1);
});

test('start: a new project with no origin keeps beads local and says so; nothing is pushed', () => {
  const root = productRepo();
  const r = scaffold(root);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /beads: no sync remote, and the project repo has no origin to sync through: its issues stay on this machine/);
  assert.equal(fakeCfg(root).pushes, undefined);
});

test('start: the dry run on a new project says what the real run will do about syncing, with and without an origin', () => {
  const syncLines = (out) => out.split('\n').filter((l) => /beads: .*(sync remote|publish)/.test(l));
  const bare = productRepo();
  const dryNone = start(['--project', bare, '--host', 'laptop', '--dry-run']);
  assert.equal(dryNone.status, 0, dryNone.out);
  assert.match(dryNone.out, /beads: would run bd init/);
  assert.match(dryNone.out, /has no origin to sync through/);
  assert.doesNotMatch(dryNone.out, /would set|would publish|and publish the issues/, 'no origin: nothing is promised');
  assert.equal(fs.existsSync(path.join(bare, '.beads')), false, 'the dry run made no database');
  const realNone = scaffold(bare);
  assert.deepEqual(syncLines(dryNone.out), syncLines(realNone.out), 'the dry run and the real run say the same');

  const { root } = projectWithOrigin();
  const dryOrigin = start(['--project', root, '--host', 'laptop', '--dry-run']);
  assert.match(dryOrigin.out, /beads: would set .*and publish the issues/);
  assert.doesNotMatch(dryOrigin.out, /has no origin to sync through/);
  assert.equal(fs.existsSync(path.join(root, '.beads')), false, 'the dry run made no database');
  const realOrigin = scaffold(root);
  assert.equal(realOrigin.status, 0, realOrigin.out);
  assert.equal(fakeCfg(root).pushes, 1, 'the real run does publish what its dry run promised');
});

test('start: a fresh clone (.beads without a database) is bootstrapped, never re-initialised', () => {
  const root = productRepo();
  fs.mkdirSync(path.join(root, '.beads'));
  fs.writeFileSync(path.join(root, '.beads', 'config.yaml'), 'sync.remote: "x"\n');
  const r = scaffold(root);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /beads: \.beads is here but this machine has no database \(a fresh clone\); run bd bootstrap to fetch them/);
  assert.match(r.out, /beads: database fetched from the project repo/);
  assert.doesNotMatch(r.out, /bd init/);
  assert.equal(fakeCfg(root).bootstrapped, true);
  assert.equal(readJson(path.join(path.dirname(root), `${path.basename(root).toLowerCase()}-team`, 'builder', '.claude', 'settings.local.json')).env.BEADS_DIR, path.join(root, '.beads'));
});

test('start: a bootstrap that fails is reported with the fix and does not stop the scaffold', () => {
  const root = productRepo();
  fs.mkdirSync(path.join(root, '.beads'));
  const r = scaffold(root, { env: { BD_FAKE_BOOTSTRAP: 'fail' } });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /beads: bd bootstrap failed: fake-bd: nothing to bootstrap from\. Fix: docs\/quickstart\.md/);
  assert.equal(fakeCfg(root), null);
});

test('start: an existing database with no remote is connected and published; one with a remote is left alone', () => {
  const { root, bare } = projectWithOrigin();
  fs.mkdirSync(path.join(root, '.beads'));
  fs.writeFileSync(path.join(root, '.beads', 'fake-config.json'), JSON.stringify({ prefix: 'acme' }));
  const r = scaffold(root);
  assert.match(r.out, /beads: database present/);
  assert.match(r.out, /beads: issues published to the project repo/);
  assert.equal(fakeCfg(root).pushes, 1);
  assert.equal(fakeCfg(root).remotes[0].url, `git+file://${bare}`);
  const again = scaffold(root);
  assert.doesNotMatch(again.out, /set the sync remote|published/);
  assert.equal(fakeCfg(root).pushes, 1);
});

test('start: a refused publish is reported; the scaffold still completes', () => {
  const { root } = projectWithOrigin();
  const r = scaffold(root, { env: { BD_FAKE_PUSH: 'fail' } });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /beads: publish failed: fake-bd: push refused\. The database works here; run `bd dolt push`/);
});

test('start: a product repo with its own beads is noted as not imported; one without is not mentioned', () => {
  const project = productRepo();
  const product = productRepo();
  fs.mkdirSync(path.join(product, '.beads'));
  const r = start(['--project', project, '--host', 'laptop', '--product-repo', product]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /beads: the product repo has its own beads workspace .*; it is not imported and nothing waits on it/);
  const plain = start(['--project', productRepo(), '--host', 'laptop', '--product-repo', productRepo()]);
  assert.doesNotMatch(plain.out, /its own beads workspace/);
});

test('start: a clone without .beads whose project repo already holds issues is bootstrapped, not initialised', () => {
  const { root, bare } = projectWithOrigin();
  const sha = cp.execFileSync(GIT, ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  cp.execFileSync(GIT, ['push', '-q', 'origin', 'HEAD:main'], { cwd: root });
  cp.execFileSync(GIT, ['update-ref', 'refs/dolt/data', sha], { cwd: bare });
  const r = scaffold(root);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /beads: the project repo already holds the team's issues; run bd bootstrap to fetch them/);
  assert.doesNotMatch(r.out, /bd init/);
  assert.equal(fakeCfg(root).bootstrapped, true);
});

test('start: bd init leaves the customer agent files alone and commits only the beads files', () => {
  const { root } = projectWithOrigin();
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# ours\n');
  fs.writeFileSync(path.join(root, 'notes.txt'), 'staged by the customer\n');
  cp.execFileSync(GIT, ['add', 'notes.txt'], { cwd: root });
  const r = scaffold(root);
  assert.equal(r.status, 0, r.out);
  assert.equal(fakeCfg(root).skipAgents, true);
  assert.match(r.out, /beads: committed \.beads/);
  const files = cp.execFileSync(GIT, ['log', '--name-only', '--format=%s', '--grep=^beads:'], { cwd: root, encoding: 'utf8' });
  assert.match(files, /beads: initialise issue tracking/);
  assert.match(files, /\.beads\/fake-config\.json/);
  assert.match(files, /beads: sync through the project repo/);
  assert.doesNotMatch(files, /notes\.txt|CLAUDE\.md/);
  assert.match(cp.execFileSync(GIT, ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }), /^A  notes\.txt$/m);
});

test('start: the local log bd writes on every close is not tracked, so a role clone can push into the project folder', () => {
  const { root } = projectWithOrigin();
  const git = (cwd, ...args) => cp.execFileSync(GIT, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const r = scaffold(root);
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.out, /is still tracked/);
  const log = path.join(root, '.beads', 'interactions.jsonl');
  assert.equal(fs.readFileSync(log, 'utf8'), '{"id":"int-1"}\n', 'the file and its lines stay');
  assert.equal(git(root, 'ls-files', '--', '.beads/interactions.jsonl'), '');
  assert.match(fs.readFileSync(path.join(root, '.beads', '.gitignore'), 'utf8'), /^\*\.db\n\/interactions\.jsonl\n$/);
  fs.appendFileSync(log, '{"id":"int-2"}\n'); // bd close
  git(root, 'config', 'receive.denyCurrentBranch', 'updateInstead');
  const clone = path.join(mk('start-role-clone-'), 'project');
  git(root, 'clone', '-q', root, clone);
  fs.writeFileSync(path.join(clone, 'plan.md'), 'a plan change\n');
  git(clone, 'add', 'plan.md');
  git(clone, '-c', 'user.name=t', '-c', 'user.email=t@t.test', 'commit', '-qm', 'plan');
  git(root, 'add', '-A'); // whatever else set-up left is committed; the log must not come back with it
  if (git(root, 'status', '--porcelain').trim()) git(root, '-c', 'user.name=t', '-c', 'user.email=t@t.test', 'commit', '-qm', 'rest');
  assert.equal(git(root, 'ls-files', '--', '.beads/interactions.jsonl'), '');
  git(clone, '-c', 'user.name=t', '-c', 'user.email=t@t.test', 'pull', '-q', '--rebase');
  git(clone, 'push', '-q', 'origin', 'HEAD');
  assert.equal(fs.readFileSync(path.join(root, 'plan.md'), 'utf8'), 'a plan change\n');
  assert.match(fs.readFileSync(log, 'utf8'), /int-2/);
});

test('start: a commit hook that refuses leaves nothing of the log step staged, and the message says where the steps are', () => {
  const { root } = projectWithOrigin();
  const hook = path.join(root, '.git', 'hooks', 'pre-commit');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, '#!/bin/sh\nif git diff --cached --name-status | grep -q "^D.*interactions"; then echo no; exit 1; fi\n', { mode: 0o755 });
  const r = scaffold(root);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /interactions\.jsonl is still tracked, .*docs\/reference\.md/);
  assert.equal(cp.execFileSync(GIT, ['diff', '--cached', '--name-only'], { cwd: root, encoding: 'utf8' }), '');
  assert.equal(cp.execFileSync(GIT, ['status', '--porcelain', '--', '.beads/.gitignore', '.beads/interactions.jsonl'], { cwd: root, encoding: 'utf8' }), '');
  assert.equal(fs.readFileSync(path.join(root, '.beads', 'interactions.jsonl'), 'utf8'), '{"id":"int-1"}\n');
});

test('start: a publish refused with HTTP 403 names the network policy and where to publish from; a dry run says it would publish', () => {
  const { root } = projectWithOrigin();
  const dry = start(['--project', root, '--host', 'laptop', '--dry-run']);
  assert.match(dry.out, /beads: would set the project repo's origin as the sync remote and publish the issues/);
  const r = scaffold(root, { env: { BD_FAKE_PUSH: '403' } });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /beads: publish refused \(HTTP 403\): this machine's network does not allow pushing beads' refs\/dolt\/data .*publish once from a machine with ordinary git access/);
  assert.doesNotMatch(r.out, /publish failed:/);
});

// ---- --launch: the team starts itself ----

// a stand-in claude that records each start (cwd, args, DELIVERY_ROLE) as one JSON file per call. The
// record is written beside its name and renamed into place, so it appears whole: waitFor reads a file
// as soon as it exists, and a record written in place was read half written ("Unexpected end of JSON
// input", hjx.1.6.8.4)
const RECORD_WRITE = 'const fs = require("fs"); const f = process.argv[1]; fs.writeFileSync(f + ".part", JSON.stringify({ cwd: process.cwd(), role: process.env.DELIVERY_ROLE, parent: process.env.CLAUDE_CODE_SESSION_ID || process.env.CLAUDE_CODE_REMOTE_SESSION_ID || process.env.CLAUDECODE || null, bgWait: process.env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS || null, compact: process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW || null, args: process.argv.slice(2) })); fs.renameSync(f + ".part", f)';
function recordingClaude() {
  const dir = mk('start-launch-rec-');
  const bin = path.join(dir, 'claude-rec');
  // `claude agents --json` lists FAKE_AGENTS (none by default), or fails when FAKE_AGENTS_FAIL is set
  fs.writeFileSync(bin, `#!/bin/sh\nif [ "$1" = agents ]; then [ -n "$FAKE_AGENTS_FAIL" ] && exit 1; printf '%s' "\${FAKE_AGENTS:-[]}"; exit 0; fi\nif [ "$1" = plugin ]; then exec "${process.execPath}" "${FAKE_PLUGIN_INSTALL}" "$@"; fi\nf="${dir}/$DELIVERY_ROLE.json"\n"${process.execPath}" -e '${RECORD_WRITE}' "$f" "$@"\n`, { mode: 0o755 });
  return { bin, dir };
}
function waitFor(files, ms = 10000) {
  const until = Date.now() + ms;
  while (Date.now() < until && !files.every((f) => fs.existsSync(f))) cp.spawnSync('sleep', ['0.1']);
  return files.every((f) => fs.existsSync(f));
}

// hjx.1.6.8.4: the record is read the moment it exists, as waitFor reads it, so it must never be seen half
// written. A preload makes every write in the writer slow (the file is created, then filled 300 ms later),
// so a record written in place is caught empty every time, and one renamed into place never is.
test('a launch record appears whole: a reader that waits only for the file never reads it half written', () => {
  const dir = mk('start-record-');
  const slow = path.join(dir, 'slow-write.js');
  fs.writeFileSync(slow, "const fs = require('fs'); fs.writeFileSync = (p, d) => { const fd = fs.openSync(p, 'w'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300); fs.writeSync(fd, String(d)); fs.closeSync(fd); };\n");
  const f = path.join(dir, 'builder.json');
  const child = cp.spawn(process.execPath, ['--require', slow, '-e', RECORD_WRITE, f, '-p', 'join'], { stdio: 'ignore' });
  const until = Date.now() + 15000;
  while (Date.now() < until && !fs.existsSync(f)) { /* poll as waitFor does, only faster */ }
  assert.ok(fs.existsSync(f), 'the record was written');
  const text = fs.readFileSync(f, 'utf8');
  assert.doesNotThrow(() => JSON.parse(text), `read ${JSON.stringify(text.slice(0, 40))}: half written`);
  assert.deepEqual(JSON.parse(text).args, ['-p', 'join']);
  child.kill();
});

test('--launch starts every role on this host in its role directory, in auto mode, with the join prompt', () => {
  const project = path.join(mk('start-launch-'), 'acme');
  const rec = recordingClaude();
  // launched from inside a Claude Code session: the roles must not inherit its identity
  const r = start(['--project', project, '--host', 'laptop', '--launch'], { env: { DELIVERY_CLAUDE_BIN: rec.bin, CLAUDE_CODE_SESSION_ID: 'parent-sess', CLAUDE_CODE_REMOTE_SESSION_ID: 'parent-remote', CLAUDECODE: '1' } });
  assert.equal(r.status, 0, r.out);
  const roles = ['chief-of-staff', 'product-manager', 'delivery-lead', 'builder'];
  assert.ok(waitFor(roles.map((i) => path.join(rec.dir, `${i}.json`))), r.out);
  for (const i of roles) {
    const call = readJson(path.join(rec.dir, `${i}.json`));
    assert.equal(fs.realpathSync(call.cwd), fs.realpathSync(path.join(path.dirname(project), 'acme-team', i)), i);
    assert.equal(call.role, i);
    assert.equal(call.parent, null, `${i} inherited the launching session's identity`);
    // a headless first turn waits for the background subagents it starts (claude stops them 10 min after the turn otherwise)
    assert.equal(call.bgWait, '0', i);
    assert.equal(call.compact, '220000', `${i} compacts in place before its rules lie far behind`);
    assert.deepEqual(call.args.slice(0, -1), ['-p', '/delivery:team join', '--permission-mode', 'auto', '--name', `${i}@acme`, '--session-id'], 'the start names its session, so the id is known before it joins');
    assert.match(call.args.at(-1), /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    assert.match(r.out, new RegExp(`${i}: started \\(pid \\d+\\), joining the team`));
  }
  assert.match(r.out, /The team is starting: each role on this machine runs its first turn/);
  assert.doesNotMatch(r.out, /Start each session in its own terminal/);
});

test('--launch skips a role already on the roster, starts nothing for other hosts, and a dry run starts nothing', () => {
  const project = path.join(mk('start-launch2-'), 'acme');
  const rec = recordingClaude();
  const dry = start(['--project', project, '--host', 'laptop', '--launch', '--dry-run'], { env: { DELIVERY_CLAUDE_BIN: rec.bin } });
  assert.match(dry.out, /chief-of-staff: would start in \S+: \S+ -p "\/delivery:team join" --permission-mode auto --name chief-of-staff@acme\n/);
  assert.equal(start(['--project', project, '--host', 'laptop'], { env: { DELIVERY_CLAUDE_BIN: rec.bin } }).status, 0);
  require('./lib/roster.js').registerInstance(project, { instance: 'chief-of-staff', session_id: 'sess-cos-1', host: 'laptop', model: 'opus', role_dir: '/x', now: new Date().toISOString() });
  const r = start(['--project', project, '--host', 'laptop', '--launch'], { env: { DELIVERY_CLAUDE_BIN: rec.bin } });
  assert.match(r.out, /chief-of-staff: already started \(session sess-cos-1\)/);
  // the session named is its newest, not the one that registered weeks ago
  const cfg = claudeConfig();
  const cos = path.join(path.dirname(project), 'acme-team', 'chief-of-staff');
  require('./lib/roster.js').registerInstance(project, { instance: 'chief-of-staff', session_id: 'sess-cos-1', host: 'laptop', model: 'opus', role_dir: cos, now: '2026-01-01T00:00:00Z' });
  require('./testing/transcript-at.js').transcriptAt(cfg, cos, 'sess-cos-2', Date.now() - 60e3);
  assert.match(start(['--project', project, '--host', 'laptop', '--launch', '--dry-run'], { config: cfg, env: { DELIVERY_CLAUDE_BIN: rec.bin } }).out, /chief-of-staff: already started \(session sess-cos-2\)/);
  assert.ok(waitFor(['product-manager', 'delivery-lead', 'builder'].map((i) => path.join(rec.dir, `${i}.json`))), r.out);
  assert.ok(!fs.existsSync(path.join(rec.dir, 'chief-of-staff.json')), 'a started role is not started twice');
  const other = start(['--project', project, '--host', 'elsewhere', '--launch'], { env: { DELIVERY_CLAUDE_BIN: rec.bin } });
  assert.equal(other.status, 1, other.out);
  assert.match(other.out, /nothing to start: no role of this team runs on host "elsewhere"/);
});

// The command set-up hands the owner. A role joins in print mode (`claude -p`), and `claude --continue` leaves
// print-mode sessions out (Claude Code's docs, "Manage sessions"): it answered "No conversation found to
// continue". `claude --resume <session id>` opens one, so the id is printed.
const talkLine = (out) => (out.split('\n').find((l) => /^ {2}(Talk to|The Chief of Staff)/.test(l)) || '').trim();
const dropRole = (project, id) => {
  const f = path.join(project, '.delivery', 'team', 'team.json');
  const t = readJson(f);
  t.roles = t.roles.filter((r) => r.id !== id);
  fs.writeFileSync(f, JSON.stringify(t, null, 2));
};

test('--launch prints the command that opens the Chief of Staff by its exact session id, shell-quoted, and never --continue', () => {
  const project = path.join(mk('start talk-'), 'acme');
  const rec = recordingClaude();
  const env = { DELIVERY_CLAUDE_BIN: rec.bin };
  const dir = path.join(path.dirname(project), 'acme-team', 'chief-of-staff');
  const dry = start(['--project', project, '--host', 'laptop', '--launch', '--dry-run'], { env });
  assert.doesNotMatch(dry.out, /--continue|--resume [0-9a-f]{8}-/, 'a dry run has no session to name');
  const r = start(['--project', project, '--host', 'laptop', '--launch'], { env });
  const f = path.join(rec.dir, 'chief-of-staff.json');
  assert.ok(waitFor([f]), r.out);
  const id = readJson(f).args.at(-1);
  assert.equal(talkLine(r.out), `Talk to the Chief of Staff: cd '${dir}' && claude --resume ${id} --permission-mode auto`);
  assert.doesNotMatch(r.out, /--continue/);
  // a role that already joined: the id the roster records
  require('./lib/roster.js').registerInstance(project, { instance: 'chief-of-staff', session_id: "sess cos'1", host: 'laptop', model: 'opus', role_dir: '/x', now: new Date().toISOString() });
  assert.equal(talkLine(start(['--project', project, '--host', 'laptop', '--launch'], { env }).out), `Talk to the Chief of Staff: cd '${dir}' && claude --resume 'sess cos'\\''1' --permission-mode auto`);
  assert.equal(talkLine(start(['--project', project, '--host', 'laptop', '--launch'], { env: { ...env, FAKE_AGENTS_FAIL: '1' } }).out), `Talk to the Chief of Staff: cd '${dir}' && claude --resume 'sess cos'\\''1' --permission-mode auto`, 'also when the open sessions cannot be listed');
  // a session open under another id is the one named
  const agents = JSON.stringify([{ sessionId: 'open-cos', cwd: dir, name: 'x', status: 'idle' }]);
  assert.equal(talkLine(start(['--project', project, '--host', 'laptop', '--launch'], { env: { ...env, FAKE_AGENTS: agents } }).out), `Talk to the Chief of Staff: cd '${dir}' && claude --resume open-cos --permission-mode auto`);
});

test('--launch with no session id to name prints a command that needs none, and names the host of a Chief of Staff elsewhere', () => {
  const project = path.join(mk('start-talk2-'), 'acme');
  const rec = recordingClaude();
  const u = start(['--project', project, '--host', 'laptop', '--launch'], { env: { DELIVERY_CLAUDE_BIN: rec.bin, FAKE_AGENTS_FAIL: '1' } });
  assert.match(u.out, /chief-of-staff: not started/);
  assert.equal(talkLine(u.out), `Talk to the Chief of Staff: cd ${path.join(path.dirname(project), 'acme-team', 'chief-of-staff')} && claude --permission-mode auto --name chief-of-staff@acme`);
  const hosts = path.join(project, '.delivery', 'team', 'hosts.json');
  const h = readJson(hosts);
  h.hosts.tower = { ...h.hosts.laptop };
  fs.writeFileSync(hosts, JSON.stringify(h));
  const f = path.join(project, '.delivery', 'team', 'team.json');
  const t = readJson(f);
  t.roles.find((x) => x.id === 'chief-of-staff').host = 'tower';
  t.roles.find((x) => x.id === 'product-manager').steward = true;
  t.roles.find((x) => x.id === 'chief-of-staff').steward = true;
  fs.writeFileSync(f, JSON.stringify(t, null, 2));
  const r = start(['--project', project, '--host', 'laptop', '--launch'], { env: { DELIVERY_CLAUDE_BIN: rec.bin } });
  assert.equal(talkLine(r.out), 'The Chief of Staff runs on host "tower": start.js --launch there prints the command that opens it.', r.out);
});

test('a team with no Chief of Staff is never told to start with it: the Product Manager is named instead', () => {
  const project = path.join(mk('start-nochief-'), 'acme');
  const rec = recordingClaude();
  const env = { DELIVERY_CLAUDE_BIN: rec.bin };
  const full = start(['--project', project, '--host', 'laptop'], { env });
  assert.match(full.out, /Start each session in its own terminal, the Chief of Staff first:/);
  assert.match(full.out, /2\. Open the Chief of Staff session and talk to it for decisions and logistics/);
  dropRole(project, 'chief-of-staff');
  const r = start(['--project', project, '--host', 'laptop'], { env });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /\nStart each session in its own terminal:\n/);
  const after = r.out.slice(r.out.indexOf('Start each session'));
  assert.match(after, /2\. This team has no Chief of Staff: open the Product Manager session and talk to it\./);
  assert.doesNotMatch(after, /the Chief of Staff first|Open the Chief of Staff|ask the Chief of Staff/);
  const l = start(['--project', project, '--host', 'laptop', '--launch', '--keep-alive', '--dry-run'], { env });
  assert.doesNotMatch(l.out, /install the Chief of Staff's own unit/);
  const go = start(['--project', project, '--host', 'laptop', '--launch'], { env });
  const f = path.join(rec.dir, 'product-manager.json');
  assert.ok(waitFor([f]), go.out);
  assert.equal(talkLine(go.out), `Talk to the Product Manager (this team has no Chief of Staff): cd ${path.join(path.dirname(project), 'acme-team', 'product-manager')} && claude --resume ${readJson(f).args.at(-1)} --permission-mode auto`);
  // another product's Chief of Staff answers for this one (served_by): that one is named
  const f2 = path.join(project, '.delivery', 'team', 'team.json');
  const before = fs.readFileSync(f2, 'utf8');
  const t = readJson(f2);
  t.roles.push({ id: 'chief-of-staff', brief: 'delivery/chief-of-staff', host: 'laptop', model: 'opus', retired: true, served_by: '/srv/other-product' });
  fs.writeFileSync(f2, JSON.stringify(t, null, 2));
  assert.match(start(['--project', project, '--host', 'laptop'], { env }).out, /2\. The Chief of Staff of \/srv\/other-product answers for this team: talk to it there\./);
  fs.writeFileSync(f2, before);
  // neither: nobody is named
  dropRole(project, 'product-manager');
  const none = start(['--project', project, '--host', 'laptop'], { env });
  assert.match(none.out, /2\. This team has no Chief of Staff and no Product Manager/);
  assert.doesNotMatch(none.out.slice(none.out.indexOf('Start each session')), /Open the|open the Product/);
});

// team-runtime-26: a launch counts the role servers the host runs (across all teams) first, and one that would
// pass budget.role_servers_cap starts none of its roles and names the setting; a dry run prints the count
const psBin = (n) => {
  const dir = bin();
  const lines = Array.from({ length: n }, (_, i) => `${400 + i} /opt/tools/bin/claude remote-control --name other${i}@beta --spawn same-dir --capacity 1`).concat(['1 /sbin/init']).join('\\n');
  fs.writeFileSync(path.join(dir, 'ps'), `#!/bin/sh\nprintf '${lines}\\n'\n`, { mode: 0o755 });
  return dir;
};
const setCap = (project, cap) => {
  const f = path.join(project, '.delivery', 'team', 'team.json');
  const t = readJson(f);
  t.budget = { ...(t.budget || {}), role_servers_cap: cap };
  fs.writeFileSync(f, JSON.stringify(t, null, 2));
};
test('--launch over the limit starts nothing', () => {
  const project = path.join(mk('start-cap-'), 'acme');
  const rec = recordingClaude();
  assert.equal(start(['--project', project, '--host', 'laptop'], { env: { DELIVERY_CLAUDE_BIN: rec.bin } }).status, 0);
  assert.equal(readJson(path.join(project, '.delivery', 'team', 'team.json')).budget.role_servers_cap, 8, 'a new manifest records the default');
  setCap(project, 3);
  const r = start(['--project', project, '--host', 'laptop', '--launch'], { path: psBin(3), env: { DELIVERY_CLAUDE_BIN: rec.bin } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /role servers on this host: 3 running; the limit is 3 \(budget\.role_servers_cap in team\.json, set there\)/);
  assert.match(r.out, /Not started: this host runs 3 role servers and the limit is 3 \(budget\.role_servers_cap in team\.json, set there\); starting chief-of-staff, product-manager, delivery-lead, builder would make 7\. Stop one, or raise the limit\./);
  assert.doesNotMatch(r.out, /: started \(pid/);
  cp.spawnSync('sleep', ['0.5']);
  assert.deepEqual(fs.readdirSync(rec.dir).filter((f) => f.endsWith('.json')), [], 'no role was started');
  // the dry run prints the count line naming the setting, and what it would refuse; it starts nothing
  const dry = start(['--project', project, '--host', 'laptop', '--launch', '--dry-run'], { path: psBin(3), env: { DELIVERY_CLAUDE_BIN: rec.bin } });
  assert.match(dry.out, /role servers on this host: 3 running; the limit is 3 \(budget\.role_servers_cap in team\.json, set there\)/);
  assert.match(dry.out, /would not start: Not started: this host runs 3 role servers/);
  // a process list that cannot be read starts nothing either
  const noPs = bin();
  fs.writeFileSync(path.join(noPs, 'ps'), '#!/bin/sh\necho "ps: permission denied" >&2\nexit 1\n', { mode: 0o755 });
  const u = start(['--project', project, '--host', 'laptop', '--launch'], { path: noPs, env: { DELIVERY_CLAUDE_BIN: rec.bin } });
  assert.equal(u.status, 1, u.out);
  assert.match(u.out, /Not started: the role servers this host runs could not be counted/);
  // under the limit (7: 3 running, 4 to start) the launch starts every role as before
  setCap(project, 7);
  const ok = start(['--project', project, '--host', 'laptop', '--launch'], { path: psBin(3), env: { DELIVERY_CLAUDE_BIN: rec.bin } });
  assert.equal(ok.status, 0, ok.out);
  assert.ok(waitFor(['chief-of-staff', 'product-manager', 'delivery-lead', 'builder'].map((i) => path.join(rec.dir, `${i}.json`))), ok.out);
});

// hjx.1.6.17 (rv-198): --launch skipped a role only when the roster had a session id, so it could start a
// second session beside one running under another id
test('--launch starts no role that already has a live session, by its role directory or its name, and none when the sessions cannot be listed', () => {
  const project = path.join(mk('start-launch3-'), 'acme');
  const rec = recordingClaude();
  const team = path.join(path.dirname(project), 'acme-team');
  const agents = JSON.stringify([
    { sessionId: 'unit-cos', cwd: path.join(team, 'chief-of-staff'), name: 'Chief of Staff', status: 'idle' },
    { sessionId: 'unit-b', cwd: '/elsewhere', name: 'builder@acme', status: 'busy' },
  ]);
  const r = start(['--project', project, '--host', 'laptop', '--launch'], { env: { DELIVERY_CLAUDE_BIN: rec.bin, FAKE_AGENTS: agents } });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /chief-of-staff: already running as Chief of Staff \(idle\) in \S+chief-of-staff; not started again/);
  assert.match(r.out, /builder: already running as builder@acme \(busy\) in \/elsewhere; not started again/);
  assert.ok(waitFor(['product-manager', 'delivery-lead'].map((i) => path.join(rec.dir, `${i}.json`))), r.out);
  for (const i of ['chief-of-staff', 'builder']) assert.ok(!fs.existsSync(path.join(rec.dir, `${i}.json`)), `${i} was started beside its live session`);
  // a list that cannot be read starts nobody
  const q = path.join(mk('start-launch4-'), 'acme');
  const rec2 = recordingClaude();
  const u = start(['--project', q, '--host', 'laptop', '--launch'], { env: { DELIVERY_CLAUDE_BIN: rec2.bin, FAKE_AGENTS_FAIL: '1' } });
  assert.match(u.out, /chief-of-staff: not started: the open sessions could not be listed/);
  cp.spawnSync('sleep', ['1']);
  assert.deepEqual(fs.readdirSync(rec2.dir).filter((f) => f.endsWith('.json')), [], 'nothing started');
});

// rv-202: --launch printed "started" when systemd-run refused the scope and nothing ran
test('--launch with a systemd-run that refuses the scope starts each role plain, and says so', () => {
  if (process.platform !== 'linux') return;
  const project = path.join(mk('start-launch5-'), 'acme');
  const rec = recordingClaude();
  const dir = bin();
  fs.writeFileSync(path.join(dir, 'systemd-run'), '#!/bin/sh\necho "Failed to start transient scope unit: refused" >&2\nexit 1\n', { mode: 0o755 });
  const rt = mk('start-rt-');
  fs.mkdirSync(path.join(rt, 'systemd'));
  fs.writeFileSync(path.join(rt, 'systemd', 'private'), '');
  const r = start(['--project', project, '--host', 'laptop', '--launch'], { path: dir, env: { DELIVERY_CLAUDE_BIN: rec.bin, XDG_RUNTIME_DIR: rt } });
  assert.equal(r.status, 0, r.out);
  const roles = ['chief-of-staff', 'product-manager', 'delivery-lead', 'builder'];
  for (const i of roles) assert.match(r.out, new RegExp(`${i}: started \\(pid \\d+, a plain start: systemd-run refused its scope\\)`), r.out);
  assert.ok(waitFor(roles.map((i) => path.join(rec.dir, `${i}.json`))), 'each role ran');
});

// rv-202-delivery-lead-8: a refused scope with the role live by the re-check (start.js stillMissing) starts
// nothing for that role, and says so; a role still missing at its re-check gets its plain start
test('--launch with a refused scope starts no plain session for a role that is live by the re-check', () => {
  if (process.platform !== 'linux') return;
  const project = path.join(mk('start-launch6-'), 'acme');
  const team = path.join(path.dirname(project), 'acme-team');
  const rec = recordingClaude();
  // the first read of the sessions lists none; every read after it (each role's re-check) lists the
  // Chief of Staff live in its role directory
  const live = JSON.stringify([{ sessionId: 'late-cos', cwd: path.join(team, 'chief-of-staff'), name: 'Chief of Staff', status: 'busy' }]);
  const wrap = path.join(rec.dir, 'claude-late');
  fs.writeFileSync(wrap, `#!/bin/sh\nif [ "$1" = agents ]; then n="${rec.dir}/agents-reads"; if [ -f "$n" ]; then printf '%s' '${live}'; else : > "$n"; printf '[]'; fi; exit 0; fi\nexec "${rec.bin}" "$@"\n`, { mode: 0o755 });
  const dir = bin();
  fs.writeFileSync(path.join(dir, 'systemd-run'), '#!/bin/sh\necho "Failed to start transient scope unit: refused" >&2\nexit 1\n', { mode: 0o755 });
  const rt = mk('start-rt6-');
  fs.mkdirSync(path.join(rt, 'systemd'));
  fs.writeFileSync(path.join(rt, 'systemd', 'private'), '');
  const r = start(['--project', project, '--host', 'laptop', '--launch'], { path: dir, env: { DELIVERY_CLAUDE_BIN: wrap, XDG_RUNTIME_DIR: rt } });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /chief-of-staff: not started: systemd-run refused its scope, and no plain start followed \(it has a live session by now\)/, r.out);
  const others = ['product-manager', 'delivery-lead', 'builder'];
  for (const i of others) assert.match(r.out, new RegExp(`${i}: started \\(pid \\d+, a plain start: systemd-run refused its scope\\)`), r.out);
  assert.ok(waitFor(others.map((i) => path.join(rec.dir, `${i}.json`))), 'each missing role ran');
  cp.spawnSync('sleep', ['1']);
  assert.ok(!fs.existsSync(path.join(rec.dir, 'chief-of-staff.json')), 'no second Chief of Staff beside the live one');
});

test('a project repo start.js creates starts on main, whatever the machine\'s git default', () => {
  const project = path.join(mk('start-main-'), 'acme');
  const r = start(['--project', project, '--host', 'laptop']);
  assert.equal(r.status, 0, r.out);
  assert.equal(cp.execFileSync(GIT, ['symbolic-ref', '--short', 'HEAD'], { cwd: project, encoding: 'utf8' }).trim(), 'main');
});

// ---- --import-beads: a product's existing backlog comes into the project once ----

// The worked example: prefix vault, 3 issues (one closed, one depending on another).
const VAULT_ISSUES = [
  { id: 'vault-a1', title: 'Cut the first release', status: 'closed', issue_type: 'task' },
  { id: 'vault-b2', title: 'Write the changelog', status: 'open', issue_type: 'task', dependencies: [{ issue_id: 'vault-b2', depends_on_id: 'vault-a1', type: 'blocks' }] },
  { id: 'vault-c3', title: 'Plan the next quarter', status: 'in_progress', issue_type: 'task' },
];
function exportFile(rows = VAULT_ISSUES, name = 'vault-export.jsonl') {
  const f = path.join(mk('start-export-'), name);
  fs.writeFileSync(f, rows.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n') + '\n');
  return f;
}
const storeIn = () => path.join(mk('start-bd-'), 'store.json');
const issuesIn = (store) => (fs.existsSync(store) ? Object.values(readJson(store).issues) : []);
const importRun = (root, file, store, extra = [], opts = {}) => start(['--project', root, '--host', 'laptop', '--prefix', 'vault', '--import-beads', file, ...extra], { ...opts, env: { BD_FAKE_STORE: store, ...(opts.env || {}) } });

test('import 1: a 3-issue export lands with the same ids, titles, statuses and dependencies', () => {
  const root = productRepo();
  const store = storeIn();
  const r = importRun(root, exportFile(), store);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /imported 3 issues/);
  const s = readJson(store);
  assert.deepEqual(Object.values(s.issues).map((x) => [x.id, x.title, x.status]).sort(), VAULT_ISSUES.map((x) => [x.id, x.title, x.status]).sort());
  assert.deepEqual(s.deps, [{ id: 'vault-b2', blocked_by: 'vault-a1' }]);
});

test('import 2: the same import again adds nothing and keeps an edit made in between', () => {
  const root = productRepo();
  const store = storeIn();
  const file = exportFile();
  assert.equal(importRun(root, file, store).status, 0);
  const s = readJson(store);
  s.issues['vault-b2'].title = 'Write the changelog (edited)';
  fs.writeFileSync(store, JSON.stringify(s));
  const r = importRun(root, file, store);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /0 new, 3 already present/);
  assert.doesNotMatch(r.out, /imported 3 issues/);
  assert.equal(issuesIn(store).length, 3);
  assert.equal(readJson(store).issues['vault-b2'].title, 'Write the changelog (edited)');
});

test('import 3: a wrong prefix, a missing file and a line that is not JSON are refused; nothing changes', () => {
  const root = productRepo();
  const store = storeIn();
  assert.equal(importRun(root, exportFile(), store).status, 0);
  const before = JSON.stringify(readJson(store));
  const bad = [
    [exportFile([...VAULT_ISSUES, { id: 'dlv-abc', title: 'Foreign', status: 'open' }]), /dlv-abc.*"dlv".*"vault"/],
    [path.join(os.tmpdir(), 'no-such-export.jsonl'), /no-such-export\.jsonl cannot be read \(no such file\)/],
    [exportFile([JSON.stringify(VAULT_ISSUES[0]), 'this is not json']), /line 2 of .* is not JSON/],
  ];
  for (const [file, words] of bad) {
    const r = importRun(root, file, store);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /import refused/);
    assert.match(r.out, words);
    assert.equal(JSON.stringify(readJson(store)), before);
  }
});

test('import 3: a refused import into a new project writes nothing at all, and mixed prefixes are refused', () => {
  const root = productRepo();
  const store = storeIn();
  const r = importRun(root, exportFile([VAULT_ISSUES[0], { id: 'dlv-abc', title: 'x' }, { id: 'zz-1', title: 'y' }]), store);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /\(2 lines do not match\)/);
  assert.equal(fs.existsSync(path.join(root, '.beads')), false);
  assert.equal(fs.existsSync(path.join(root, '.delivery')), false);
  assert.equal(fs.existsSync(store), false);
});

test('import 4: a second machine starting from a fresh clone finds the same 3 issues', () => {
  const { root, bare } = projectWithOrigin();
  const store = storeIn();
  const r = importRun(root, exportFile(), store);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /beads: issues published to the project repo/);
  cp.execFileSync(GIT, ['push', '-q', 'origin', 'HEAD:main'], { cwd: root });
  const clone = path.join(mk('start-clone-'), 'vault-planning');
  cp.execFileSync(GIT, ['clone', '-q', '-b', 'main', bare, clone]);
  fs.rmSync(path.join(clone, '.beads', 'fake-config.json'), { force: true }); // the database is never in git
  const store2 = storeIn();
  const r2 = start(['--project', clone, '--host', 'laptop'], { env: { BD_FAKE_STORE: store2 } });
  assert.equal(r2.status, 0, r2.out);
  assert.match(r2.out, /database fetched from the project repo/);
  assert.deepEqual(issuesIn(store2).map((x) => x.id).sort(), ['vault-a1', 'vault-b2', 'vault-c3']);
  assert.match(start(['--check', '--project', clone], { env: { BD_FAKE_STORE: store2 } }).out, /\[pass\] beads issues: 3 issues in /);
});

test('import 5: --check shows the issue count; 0 on a new project; no row without .beads', () => {
  const root = productRepo();
  const store = storeIn();
  assert.equal(start(['--project', root, '--host', 'laptop', '--prefix', 'vault'], { env: { BD_FAKE_STORE: store } }).status, 0);
  assert.match(start(['--check', '--project', root], { env: { BD_FAKE_STORE: store } }).out, /\[pass\] beads issues: 0 issues in .*\.beads/);
  assert.equal(importRun(root, exportFile(), store).status, 0);
  assert.match(start(['--check', '--project', root], { env: { BD_FAKE_STORE: store } }).out, /\[pass\] beads issues: 3 issues in .*\.beads/);
  assert.doesNotMatch(start(['--check', '--project', productRepo()]).out, /beads issues/);
});

test('import 6: --dry-run says what it would import and changes nothing', () => {
  const snapshot = (root) => JSON.stringify([
    cp.execFileSync('find', [root, '-not', '-path', '*/.git/*'], { encoding: 'utf8' }),
    cp.execFileSync(GIT, ['log', '--oneline'], { cwd: root, encoding: 'utf8' }),
    cp.execFileSync(GIT, ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }),
  ]);
  const root = productRepo();
  const store = storeIn();
  const before = snapshot(root);
  const r = importRun(root, exportFile(), store, ['--dry-run']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /would import 3 issues/);
  assert.equal(snapshot(root), before);
  assert.equal(fs.existsSync(store), false);
  // a refusal under --dry-run is the same refusal
  const refused = importRun(root, exportFile([{ id: 'dlv-abc', title: 'x' }]), store, ['--dry-run']);
  assert.equal(refused.status, 1, refused.out);
  assert.match(refused.out, /dlv-abc.*"dlv".*"vault"/);
  assert.equal(snapshot(root), before);
  // on an existing database it counts what is new and what is there
  assert.equal(importRun(root, exportFile(), store).status, 0);
  const again = importRun(root, exportFile(), store, ['--dry-run']);
  assert.match(again.out, /would import 0 new, 3 already present/);
});

test('import: an empty export imports 0 issues and succeeds; an issue the database already had is kept beside the new ones', () => {
  const root = productRepo();
  const store = storeIn();
  const empty = importRun(root, exportFile([]), store);
  assert.equal(empty.status, 0, empty.out);
  assert.match(empty.out, /imported 0 issues/);
  const s = fs.existsSync(store) ? readJson(store) : { issues: {}, deps: [] };
  s.issues['vault-own'] = { id: 'vault-own', title: 'Already here', status: 'open', type: 'task', labels: [], metadata: {}, notes: '', priority: 2, description: '', assignee: '' };
  fs.writeFileSync(store, JSON.stringify(s));
  const r = importRun(root, exportFile(), store);
  assert.match(r.out, /imported 3 issues/);
  assert.deepEqual(issuesIn(store).map((x) => x.id).sort(), ['vault-a1', 'vault-b2', 'vault-c3', 'vault-own']);
});

test('import: a publish refused with HTTP 403 keeps the import locally and prints the existing 403 message', () => {
  const { root } = projectWithOrigin();
  const store = storeIn();
  const r = importRun(root, exportFile(), store, [], { env: { BD_FAKE_PUSH: '403' } });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /imported 3 issues/);
  assert.match(r.out, /beads: publish refused \(HTTP 403\)/);
  assert.equal(issuesIn(store).length, 3);
});

test('import: without the beads tool on PATH the import is refused before anything is written', () => {
  const root = productRepo();
  const r = start(['--project', root, '--host', 'laptop', '--prefix', 'vault', '--import-beads', exportFile()], { path: bin({ bd: false }) });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /import refused: bd is not on PATH/);
  assert.equal(fs.existsSync(path.join(root, '.delivery')), false);
});

test('import: the product repo\'s own beads message names the flag', () => {
  const root = productRepo();
  const product = productRepo();
  fs.mkdirSync(path.join(product, '.beads'));
  const r = start(['--project', root, '--host', 'laptop', '--product-repo', product]);
  assert.match(r.out, /not imported and nothing waits on it.*--import-beads <file>/);
});

test('start: a delivery lead prepared without a product checkout is prepared again once the product is known', () => {
  const project = productRepo();
  const product = productRepo();
  const remote = productRepo();
  require('child_process').execFileSync('git', ['-C', product, 'remote', 'add', 'origin', remote]);
  const args = ['--project', project, '--host', 'laptop', '--product-repo', product];
  assert.equal(start(args).status, 0);
  const dir = path.join(path.resolve(project, '..'), `${JSON.parse(fs.readFileSync(path.join(project, '.delivery', 'team', 'team.json'), 'utf8')).project}-team`, 'delivery-lead', 'product');
  assert.ok(fs.existsSync(dir), 'prepared with one');
  require('child_process').execFileSync('git', ['-C', product, 'worktree', 'remove', '--force', dir]);
  const again = start(args);
  assert.match(again.out, /delivery-lead: re-prepared for a product checkout/);
  assert.ok(fs.existsSync(dir));
});

test('start: says when the host name it commits comes from this machine, and not when one is chosen', () => {
  assert.match(start(['--project', productRepo(), '--dry-run']).out, /delivery start: the host name "[^"]+" comes from this machine and is committed/);
  assert.doesNotMatch(start(['--project', productRepo(), '--host', 'laptop', '--dry-run']).out, /comes from this machine/);
});

// Copilot on #112: an owner who changes the team's permission mode changes it for every existing role,
// not only new ones; the role's saved default follows team.json (kk5).
test('start: changing --permission-mode re-prepares existing roles so their saved default follows', () => {
  const project = productRepo();
  const modeOf = () => {
    const dir = path.join(path.dirname(project), `${path.basename(project)}-team`, 'chief-of-staff', '.claude', 'settings.local.json');
    const team = path.join(path.resolve(project, '..'), `${JSON.parse(fs.readFileSync(path.join(project, '.delivery', 'team', 'team.json'), 'utf8')).project}-team`, 'chief-of-staff', '.claude', 'settings.local.json');
    const f = fs.existsSync(team) ? team : dir;
    return (JSON.parse(fs.readFileSync(f, 'utf8')).permissions || {}).defaultMode;
  };
  assert.equal(start(['--project', project, '--host', 'laptop']).status, 0);
  assert.equal(modeOf(), 'auto', 'a new team: auto');
  const toDefault = start(['--project', project, '--host', 'laptop', '--permission-mode', 'default']);
  assert.equal(toDefault.status, 0, toDefault.out);
  assert.match(toDefault.out, /chief-of-staff: re-prepared for the permission mode/);
  assert.equal(modeOf(), undefined, 'the owner chose default: no saved default left');
  const toEdits = start(['--project', project, '--host', 'laptop', '--permission-mode', 'acceptEdits']);
  assert.match(toEdits.out, /chief-of-staff: re-prepared for the permission mode/);
  assert.equal(modeOf(), 'acceptEdits');
  assert.match(start(['--project', project, '--host', 'laptop']).out, /chief-of-staff: already prepared/, 'unchanged: left as it is');
});

// Copilot on #112: a dry run previews the mode the real run would apply, not the one team.json still
// holds; and a re-preparation for the mode without --user keeps the role's saved actor
test('start: a mode change previews correctly in a dry run and keeps the role\'s actor', () => {
  const project = productRepo();
  const roleFile = (f) => path.join(path.resolve(project, '..'), `${JSON.parse(fs.readFileSync(path.join(project, '.delivery', 'team', 'team.json'), 'utf8')).project}-team`, 'chief-of-staff', f);
  assert.equal(start(['--project', project, '--host', 'laptop', '--user', 'alice']).status, 0);
  const preview = start(['--project', project, '--host', 'laptop', '--permission-mode', 'default', '--dry-run']);
  assert.equal(preview.status, 0, preview.out);
  assert.match(preview.out, /chief-of-staff: would re-prepare for the permission mode/);
  const real = start(['--project', project, '--host', 'laptop', '--permission-mode', 'default']);
  assert.match(real.out, /chief-of-staff: re-prepared for the permission mode/);
  assert.equal(JSON.parse(fs.readFileSync(roleFile('.delivery-role.json'), 'utf8')).actor, 'alice@laptop/chief-of-staff');
  assert.equal(JSON.parse(fs.readFileSync(roleFile(path.join('.claude', 'settings.local.json')), 'utf8')).env.BEADS_ACTOR, 'alice@laptop/chief-of-staff');
});

// Copilot on #115 (07t): a role prepared before the plugin wrote PATH gets it when start runs again;
// a PATH the user set, even an empty one, is left alone
test('start: an already prepared role without PATH is re-prepared for PATH; a user PATH is kept', () => {
  const project = productRepo();
  const settingsFile = () => path.join(path.resolve(project, '..'), `${JSON.parse(fs.readFileSync(path.join(project, '.delivery', 'team', 'team.json'), 'utf8')).project}-team`, 'chief-of-staff', '.claude', 'settings.local.json');
  assert.equal(start(['--project', project, '--host', 'laptop']).status, 0);
  const s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  assert.ok(s.env.PATH, 'a new role gets a PATH');
  delete s.env.PATH; // as prepared by an older plugin
  fs.writeFileSync(settingsFile(), JSON.stringify(s));
  const again = start(['--project', project, '--host', 'laptop']);
  assert.match(again.out, /chief-of-staff: re-prepared for PATH/);
  assert.ok(JSON.parse(fs.readFileSync(settingsFile(), 'utf8')).env.PATH);
  const u = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  u.env.PATH = '';
  fs.writeFileSync(settingsFile(), JSON.stringify(u));
  assert.match(start(['--project', project, '--host', 'laptop']).out, /chief-of-staff: already prepared/);
  assert.equal(JSON.parse(fs.readFileSync(settingsFile(), 'utf8')).env.PATH, '');
});

// hjx.2: the per-host limit on sealed test runs, and a host that cannot seal one
test('check: sealed test runs fail without bwrap, and say how many capped runs fit in memory', () => {
  const { sealRow } = require('./start.js');
  const GB = 1024 * 1024 * 1024;
  const none = sealRow({ env: {}, bwrap: null, freeBytes: 16 * GB });
  assert.equal(none.status, 'fail');
  assert.match(none.detail, /run-tests\.js refuses every run here/);
  const roomy = sealRow({ env: {}, bwrap: '/usr/bin/bwrap', freeBytes: 9 * GB });
  assert.equal(roomy.status, 'pass');
  assert.match(roomy.detail, /each run may take 2048 MB of memory, 9216 MB available: at most 4 at once on this host/);
  const tight = sealRow({ env: {}, bwrap: '/usr/bin/bwrap', freeBytes: 3 * GB });
  assert.equal(tight.status, 'warn');
  assert.match(tight.detail, /at most 1 at once/);
  // a lower cap fits more runs
  assert.equal(sealRow({ env: { DELIVERY_TEST_TMP_MB: '512' }, bwrap: '/usr/bin/bwrap', freeBytes: 3 * GB }).status, 'pass');
  // checkPrerequisites carries the row
  assert.ok(checkPrerequisites({ env: { PATH: '/bin' }, services: [] }).some((r) => r.name === 'sealed test runs'));
});

// hjx.1.6.14: --check rates each delivery and Remote Control service's task limit against the team on
// this host, through the systemctl on PATH; a low one warns and never fails the check
test('start.js --check warns for a service whose TasksMax is under what the team needs, with the command that raises it, and passes one that fits', () => {
  const root = mk('start-proj-');
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  fs.writeFileSync(path.join(root, '.delivery', 'team', 'team.json'), JSON.stringify({ project: 'ex', prefix: 'ex', roles: [{ id: 'chief-of-staff', host: 'pc' }, { id: 'builder', host: 'pc', count: 2 }] }));
  const dir = bin({ units: { 'claude-rc-chief-of-staff.service': 'TasksMax=300\nTasksCurrent=182\nActiveState=active', 'delivery-watchdog-x.service': 'TasksMax=4096\nTasksCurrent=40\nActiveState=inactive' } });
  const r = start(['--check', '--project', root], { path: dir, env: { DELIVERY_HOST: 'pc' } });
  if (process.platform !== 'linux') { assert.doesNotMatch(r.out, /service claude-rc/); return; }
  assert.match(r.out, /\[warn\] service claude-rc-chief-of-staff\.service: TasksMax 300, 182 in use; the team has 3 role sessions on this host, which need 4096\. Fix: systemctl --user set-property claude-rc-chief-of-staff\.service TasksMax=4096/);
  assert.match(r.out, /\[pass\] service delivery-watchdog-x\.service: TasksMax 4096/);
  assert.doesNotMatch(r.out, /\[fail\] service /, 'a low limit warns; it is never a missing prerequisite');
  assert.doesNotMatch(r.out, /missing: .*service /);
  assert.doesNotMatch(start(['--check', '--project', root], { path: bin(), env: { DELIVERY_HOST: 'pc' } }).out, /\] service /, 'no services: no rows');
});

// ---- a user unit that serves a role directory (hjx.1.6.10.1.2.1) ----

const unitsIn = (home) => { const d = path.join(home, '.config', 'systemd', 'user'); fs.mkdirSync(d, { recursive: true }); return d; };
const handUnit = (dir) => `[Unit]\nDescription=mine\n\n[Service]\nWorkingDirectory=${dir}\nExecStart=/opt/tools/bin/claude remote-control --name cos\nRestart=always\nTasksMax=300\n`;
const ownUnit = (root, dir) => `[Service]\nWorkingDirectory=${dir}\nExecStart=/usr/bin/env "node" "${path.join(root, '.delivery', 'bin', 'delivery.js')}" "host-manager.js" "run-session" "--project" "${root}" "--instance" "chief-of-staff"\n`;

test('--check names a role unit the plugin did not write with the exact fix, and the plugin\'s own beside it as the blocker; it never changes that unit', () => {
  const project = path.join(mk('start-units-'), 'acme');
  assert.equal(start(['--project', project, '--host', 'pc']).status, 0);
  const cos = path.join(path.dirname(project), 'acme-team', 'chief-of-staff');
  const home = mk('start-home-');
  const d = unitsIn(home);
  const env = { HOME: home, DELIVERY_HOST: 'pc' };
  // the plugin's own unit alone: it is the role's start path
  fs.writeFileSync(path.join(d, 'delivery-role-chief-of-staff-x.service'), ownUnit(project, cos));
  assert.match(start(['--check', '--project', project], { env }).out, /\[pass\] role unit chief-of-staff: delivery-role-chief-of-staff-x\.service, the delivery plugin's own, serves /);
  // a hand-written one beside it: two start paths
  fs.writeFileSync(path.join(d, 'claude-rc-chief-of-staff.service'), handUnit(cos));
  const both = start(['--check', '--project', project], { env }).out;
  assert.match(both, /\[warn\] role unit chief-of-staff: claude-rc-chief-of-staff\.service serves \S+chief-of-staff with claude remote-control, and the delivery plugin did not write it; the plugin's own delivery-role-chief-of-staff-x\.service serves it too: two start paths for one role directory, so the plugin starts neither/, both);
  assert.match(both, /stop and disable claude-rc-chief-of-staff\.service \(systemctl --user disable --now claude-rc-chief-of-staff\.service; the plugin never changes it\), then install the plugin's own: node \S+delivery\.js host-manager\.js install-role --project \S+\/acme/, both);
  // the hand-written one alone: it blocks the plugin's own unit
  fs.rmSync(path.join(d, 'delivery-role-chief-of-staff-x.service'));
  const hand = start(['--check', '--project', project], { env }).out;
  assert.match(hand, /\[warn\] role unit chief-of-staff: claude-rc-chief-of-staff\.service serves \S+ with claude remote-control, and the delivery plugin did not write it; the plugin's own unit is not installed while it does/, hand);
  assert.equal(fs.readFileSync(path.join(d, 'claude-rc-chief-of-staff.service'), 'utf8'), handUnit(cos), 'left byte for byte');
  // after the fix (stopped and disabled, its file still there) the warning goes
  assert.doesNotMatch(start(['--check', '--project', project], { env: { ...env, SD_DORMANT: '1' } }).out, /role unit chief-of-staff/);
  // no unit: no row
  assert.doesNotMatch(start(['--check', '--project', project], { env: { HOME: mk('start-home-'), DELIVERY_HOST: 'pc' } }).out, /role unit/);
});

test('--launch starts no role a user unit serves; --keep-alive installs the Chief of Staff\'s own unit first, unless a unit the plugin did not write serves it', () => {
  const project = path.join(mk('start-units2-'), 'acme');
  const rec = recordingClaude();
  const home = mk('start-home-');
  const log = path.join(mk('start-sd-'), 'calls.log');
  const team = path.join(path.dirname(project), 'acme-team');
  assert.equal(start(['--project', project, '--host', 'laptop']).status, 0);
  fs.writeFileSync(path.join(unitsIn(home), 'mine-builder.service'), handUnit(path.join(team, 'builder')));
  // the second guard, apart from the seal's network: a stand-in on the directory's port, on the seal's own
  // loopback, hears nothing from this run, because its environment keeps the seal's mark
  const heard = path.join(mk('start-directory-'), 'requests');
  const standIn = cp.spawn(process.execPath, ['-e', `const fs = require('fs');
const s = require('http').createServer((q, a) => { fs.appendFileSync(process.argv[1], q.method + ' ' + q.url + '\\n'); q.resume(); q.on('end', () => { a.setHeader('content-type', 'application/json'); a.end('[]'); }); });
s.on('error', () => { fs.writeFileSync(process.argv[1] + '.state', 'busy'); process.exit(0); });
s.listen(8085, '127.0.0.1', () => fs.writeFileSync(process.argv[1] + '.state', 'up'));`, heard], { stdio: 'ignore' });
  for (let i = 0; i < 100 && !fs.existsSync(`${heard}.state`); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  let r;
  try { r = start(['--project', project, '--host', 'laptop', '--launch', '--keep-alive'], { env: { DELIVERY_CLAUDE_BIN: rec.bin, HOME: home, SYSTEMCTL_LOG: log, DELIVERY_HOST: 'laptop' } }); } finally { standIn.kill(); }
  // busy: a seal made by an older runner shares the host's network, so the port is not this test's to bind
  if (fs.readFileSync(`${heard}.state`, 'utf8') === 'up') assert.equal(fs.existsSync(heard) ? fs.readFileSync(heard, 'utf8') : '', '', 'a sealed run reaches no service directory');
  assert.match(r.out, /builder: not started: it is served by the user unit mine-builder\.service, its start path/, r.out);
  const own = fs.readdirSync(unitsIn(home)).find((f) => /^delivery-role-chief-of-staff-[0-9a-f]{8}\.service$/.test(f));
  assert.ok(own, `the Chief of Staff's unit is written: ${r.out}`);
  assert.match(fs.readFileSync(path.join(unitsIn(home), own), 'utf8'), /"host-manager\.js" "run-session" "--project" "\S+\/acme" "--instance" "chief-of-staff"/);
  const calls = fs.readFileSync(log, 'utf8');
  assert.match(calls, new RegExp(`^--user enable --now ${own.replace(/\./g, '\\.')}$`, 'm'), calls);
  assert.match(r.out, new RegExp(`chief-of-staff: not started: it is served by the user unit ${own.replace(/\./g, '\\.')}`), r.out);
  assert.ok(waitFor(['product-manager', 'delivery-lead'].map((i) => path.join(rec.dir, `${i}.json`))), r.out);
  for (const i of ['chief-of-staff', 'builder']) assert.ok(!fs.existsSync(path.join(rec.dir, `${i}.json`)), `${i} was started beside its unit`);
  assert.equal(talkLine(r.out), `The Chief of Staff runs under its user unit ${own}: open chief-of-staff@acme in the Claude app (a second session in its folder would run beside it).`, r.out);
  // a hand-written unit on the Chief of Staff's directory: nothing installed, named with the fix
  const q = path.join(mk('start-units3-'), 'acme');
  const h2 = mk('start-home-');
  assert.equal(start(['--project', q, '--host', 'laptop']).status, 0);
  fs.writeFileSync(path.join(unitsIn(h2), 'claude-rc-chief-of-staff.service'), handUnit(path.join(path.dirname(q), 'acme-team', 'chief-of-staff')));
  const log2 = path.join(mk('start-sd-'), 'calls.log');
  const r2 = start(['--project', q, '--host', 'laptop', '--launch', '--keep-alive'], { env: { DELIVERY_CLAUDE_BIN: recordingClaude().bin, HOME: h2, SYSTEMCTL_LOG: log2, DELIVERY_HOST: 'laptop' } });
  assert.match(r2.out, /role unit: not installed: .*claude-rc-chief-of-staff\.service serves .* stop and disable claude-rc-chief-of-staff\.service/, r2.out);
  assert.deepEqual(fs.readdirSync(unitsIn(h2)).filter((f) => /^delivery-role-/.test(f)), []);
  const named = (fs.existsSync(log2) ? fs.readFileSync(log2, 'utf8') : '').split('\n').filter((l) => /claude-rc-chief-of-staff|delivery-role-/.test(l));
  assert.deepEqual(named.filter((l) => !/^--user is-(enabled|active) claude-rc-chief-of-staff\.service$/.test(l)), [], 'only reads of its state name either unit');
});

test('a run the owner recorded as unsealed: its mark alone reaches the child start.js builds, which posts nothing to the directory', (t) => {
  const project = path.join(mk('start-mark-'), 'acme');
  const rec = recordingClaude();
  const home = mk('start-home-');
  const log = path.join(mk('start-sd-'), 'calls.log');
  assert.equal(start(['--project', project, '--host', 'laptop']).status, 0);
  const heard = path.join(mk('start-directory-'), 'requests');
  const standIn = cp.spawn(process.execPath, ['-e', `const fs = require('fs');
const s = require('http').createServer((q, a) => { fs.appendFileSync(process.argv[1], q.method + ' ' + q.url + '\\n'); q.resume(); q.on('end', () => { a.setHeader('content-type', 'application/json'); a.end('[]'); }); });
s.on('error', () => { fs.writeFileSync(process.argv[1] + '.state', 'busy'); process.exit(0); });
s.listen(8085, '127.0.0.1', () => fs.writeFileSync(process.argv[1] + '.state', 'up'));`, heard], { stdio: 'ignore' });
  const saved = process.env.DELIVERY_SEAL_ACTIVE;
  const savedMark = process.env.DELIVERY_UNSEALED_TEST_RUN;
  try {
    for (let i = 0; i < 100 && !fs.existsSync(`${heard}.state`); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    // busy: this seal shares the host's network, so without the seal's mark the run must not go ahead
    if (fs.readFileSync(`${heard}.state`, 'utf8') !== 'up') { t.skip('the directory port is not this test\'s to bind'); return; }
    delete process.env.DELIVERY_SEAL_ACTIVE;
    process.env.DELIVERY_UNSEALED_TEST_RUN = '1';
    const r = start(['--project', project, '--host', 'laptop', '--launch', '--keep-alive'], { env: { DELIVERY_CLAUDE_BIN: rec.bin, HOME: home, SYSTEMCTL_LOG: log, DELIVERY_HOST: 'laptop' } });
    assert.match(r.out, /role unit: Installed/, r.out);
    assert.equal(fs.existsSync(heard) ? fs.readFileSync(heard, 'utf8') : '', '', 'the mark keeps the run off the directory');
  } finally {
    standIn.kill();
    if (savedMark === undefined) delete process.env.DELIVERY_UNSEALED_TEST_RUN; else process.env.DELIVERY_UNSEALED_TEST_RUN = savedMark;
    if (saved !== undefined) process.env.DELIVERY_SEAL_ACTIVE = saved;
  }
});

// 5e9x: the resolver a launcher written by 0.65.10 and earlier embeds: a recorded checkout always ran
const OLD_RESOLVE = `function resolveInstalledRoot({ project, atInstall, configDir }) {
  const ok = (p) => !!p && fs.existsSync(path.join(p, 'scripts', 'watchdog.js'));
  const cache = path.join(configDir || path.join(os.homedir(), '.claude'), 'plugins');
  if (ok(atInstall) && !atInstall.startsWith(cache + path.sep)) return atInstall;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(cache, 'installed_plugins.json'), 'utf8'));
    for (const [k, v] of Object.entries(j.plugins || j)) {
      if (!/^delivery@/.test(k)) continue;
      const rank = (e) => (e.projectPath && project && path.resolve(e.projectPath) === path.resolve(project) ? 0 : e.scope === 'user' ? 1 : 2);
      const ver = (e) => String(e.version || '').split('.').map((n) => parseInt(n, 10) || 0);
      const newer = (a, b) => { const x = ver(a), y = ver(b); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0); return 0; };
      const found = (Array.isArray(v) ? v : [v]).filter((e) => e && ok(e.installPath)).sort((a, b) => rank(a) - rank(b) || newer(a, b));
      if (found.length) return found[0].installPath;
    }
  } catch (err) { /* fall back below */ }
  return ok(atInstall) ? atInstall : null;
}`;

// a project at 0.65.1 installed, a 0.58.0 checkout, and a launcher; run(): what the launcher runs
function launcherCase() {
  const L = require('./lib/launcher.js');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'start-launcher-')));
  const cfg = path.join(tmp, 'cfg');
  const plugin = (dir, v) => {
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'delivery', version: v }));
    fs.writeFileSync(path.join(dir, 'scripts', 'watchdog.js'), '');
    fs.writeFileSync(path.join(dir, 'scripts', 'echo.js'), `console.log(${JSON.stringify(v)});\n`);
    return dir;
  };
  const installed = plugin(path.join(cfg, 'plugins', 'cache', 'm', 'delivery', '0.65.1'), '0.65.1');
  fs.writeFileSync(path.join(cfg, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'delivery@m': [{ scope: 'user', installPath: installed, version: '0.65.1' }] } }));
  const stale = plugin(path.join(tmp, 'wt-req', 'plugins', 'delivery'), '0.58.0');
  const proj = path.join(tmp, 'proj');
  fs.mkdirSync(path.join(proj, '.delivery'), { recursive: true });
  const file = L.launcherPath(proj);
  const env = { ...process.env, CLAUDE_CONFIG_DIR: cfg };
  for (const k of ['DELIVERY_ROLE', 'DELIVERY_ROLE_ID', 'DELIVERY_ROLE_DIR']) delete env[k];
  // the launcher as 0.65.10 wrote it from the checkout: the same text but the resolver it embedded
  const oldText = () => L.launcherBody(proj, stale, cfg).replace(L.RESOLVER, OLD_RESOLVE);
  const writeOld = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, oldText()); };
  const run = () => cp.spawnSync(process.execPath, [file, 'echo.js'], { encoding: 'utf8', env }).stdout.trim();
  const go = (args, extra = {}) => { let out = ''; const code = require('./start.js').main(['--launcher', '--project', proj, ...args], { env, write: (x) => { out += x; }, pluginRoot: installed, cwd: tmp, ...extra }); return { code, out }; };
  return { tmp, cfg, installed, stale, proj, file, env, oldText, writeOld, run, go };
}

// start.js --launcher rewrites a project's plugin-written launcher with the running plugin's text, on its
// own, and names the plugin it runs after: one written from a stale checkout runs the installed plugin
test('launcher rewrite runs the installed plugin', () => {
  const c = launcherCase();
  c.writeOld();
  assert.equal(require('./lib/migrate-proof.js').bodyProblem(c.oldText(), { kind: 'launcher', root: c.proj, current: 'x' }), null, 'the old text is one --migrate knows as the plugin\'s');
  assert.equal(c.run(), '0.58.0', 'before: the stale checkout runs');
  const r = c.go([]);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out, `Rewrote ${c.file}; it runs the delivery plugin at ${c.installed} (0.65.1)\n`);
  assert.equal(c.run(), '0.65.1', 'after: the installed plugin runs');
  assert.doesNotMatch(fs.readFileSync(c.file, 'utf8'), /wt-req/);
  const again = c.go([]);
  assert.equal(again.code, 0);
  assert.match(again.out, /^Unchanged: /);
  assert.equal(c.go([], { cwd: c.tmp, env: { ...c.env, DELIVERY_ROLE: 'delivery-lead' } }).code, 0, 'a role session may rewrite a plugin-written launcher');
  let out = '';
  assert.equal(require('./start.js').main(['--launcher'], { env: c.env, write: (x) => { out += x; }, pluginRoot: c.installed }), 2);
  assert.match(out, /--launcher needs --project <root>/);
  out = '';
  assert.equal(require('./start.js').main(['--launcher', '--project', c.cfg], { env: c.env, write: (x) => { out += x; }, pluginRoot: c.installed }), 1);
  assert.match(out, /is not a delivery project; no launcher was written/);
  assert.ok(!fs.existsSync(path.join(c.cfg, '.delivery')));
});

test('launcher rewrite refuses a missing launcher', () => {
  const c = launcherCase();
  const r = c.go([]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /has no launcher at .*so there is none to rewrite; the start pass .* writes it\. Nothing was written/);
  assert.ok(!fs.existsSync(path.join(c.proj, '.delivery', 'bin')), 'no bin directory, no .gitignore, no launcher');
});

test('launcher rewrite leaves a hand-written launcher', () => {
  const c = launcherCase();
  c.writeOld();
  fs.appendFileSync(c.file, '// mine\n');
  const edited = fs.readFileSync(c.file, 'utf8');
  const r = c.go([]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /is not the plugin's own text \(it is not a text the plugin has written .*\), so it is left alone; nothing was written\. To replace it .* --force, from a shell outside any role session/);
  assert.equal(fs.readFileSync(c.file, 'utf8'), edited);
  // the owner's --force replaces it
  const f = c.go(['--force']);
  assert.equal(f.code, 0, f.out);
  assert.match(f.out, /^Rewrote /);
  assert.equal(c.run(), '0.65.1');
  // --force alone is a usage error
  let out = '';
  assert.equal(require('./start.js').main(['--force'], { env: c.env, write: (x) => { out += x; } }), 2);
  assert.match(out, /--force goes with --launcher/);
});

test('launcher force is refused in a role session', () => {
  const c = launcherCase();
  c.writeOld();
  fs.appendFileSync(c.file, '// mine\n');
  const edited = fs.readFileSync(c.file, 'utf8');
  const byEnv = c.go(['--force'], { env: { ...c.env, DELIVERY_ROLE: 'delivery-lead' } });
  assert.equal(byEnv.code, 2, byEnv.out);
  assert.match(byEnv.out, /--force replaces a launcher that is not the plugin's own text, which is the owner's, typed outside any role session \(DELIVERY_ROLE is set\); nothing was written/);
  const roleDir = path.join(c.tmp, 'role');
  fs.mkdirSync(roleDir);
  fs.writeFileSync(path.join(roleDir, '.delivery-role.json'), '{}');
  const byDir = c.go(['--force'], { cwd: roleDir });
  assert.equal(byDir.code, 2, byDir.out);
  assert.match(byDir.out, /is a role directory\); nothing was written/);
  assert.equal(fs.readFileSync(c.file, 'utf8'), edited);
});

// --owner-record: the owner's verified record answers the front door step in place of a typed yes (the cases on
// a scratch machine are in migrate-apply.test.js). Here the real command line: no terminal, a store with no
// such record, and the help that names the form.
test('start.js --migrate --apply --owner-record with a record that does not verify in the named store installs nothing and says why', () => {
  const dir = mk('owner-record-');
  const store = path.join(dir, 'store');
  fs.mkdirSync(path.join(store, '.delivery'), { recursive: true });
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_STATE_HOME: path.join(home, '.state') };
  for (const k of ['DELIVERY_ROLE', 'DELIVERY_ROLE_ID', 'DELIVERY_ROLE_DIR']) delete env[k];
  const applyArgs = ['--migrate', '--apply', '--install', 'front-door', '--owner-record', 'dec-chief-of-staff-000045', '--record-project', store];
  // as a plain child of this suite it runs inside the suite's sandbox: not a run from outside any session, so the
  // record is not even read (fifth finding of the review of 0.65.24: it was, and a verified record would have applied)
  const sealed = cp.spawnSync(process.execPath, [START, ...applyArgs], { encoding: 'utf8', env, cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(sealed.status, 2, sealed.stdout + sealed.stderr);
  assert.match(sealed.stdout, /--apply on an owner record is run by the host manager or at a terminal outside any role session \(whether a role session runs this command cannot be read .*this sandbox is one any session can make around a command/);
  // as the owner's shell runs it
  const r = cp.spawnSync(process.execPath, [AS_SHELL, ...applyArgs], { encoding: 'utf8', env, cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /the owner record is not taken, so nothing was applied: dec-chief-of-staff-000045 does not verify/);
  assert.doesNotMatch(r.stdout, /needs a terminal/, 'on a record no terminal is asked for');
  assert.equal(fs.existsSync(path.join(home, '.config', 'systemd')), false, 'no unit written');
  const help = cp.spawnSync(process.execPath, [START, '--help'], { encoding: 'utf8', env });
  assert.match(help.stdout, /--migrate --apply --install front-door --owner-record <dec-\.\.\.> \[--record-project <root>\]/);
  const lone = cp.spawnSync(process.execPath, [START, '--migrate', '--owner-record', 'dec-x-1'], { encoding: 'utf8', env });
  assert.equal(lone.status, 2);
  assert.match(lone.stdout, /--owner-record and --record-project go with --migrate --apply, or with --project to onboard a product/);
});

// ---- the Chief of Staff onboards a product on the owner's record (04ho) ----
// In process, so the record store can be a fake that answers only for the store it was made for, as the real
// one does. The environment is the Chief of Staff's: its role variables, its own beads database and project.
const S = require('./start.js');
function onboardCase({ quote = 'please onboard garden for me', statement = null, by = 'chief-of-staff', source = 'human', ok = true, role = 'chief-of-staff', home = 'home', uv = true, bd = true } = {}) {
  const base = mk('onboard-');
  const project = path.join(base, 'garden');
  const store = path.join(base, 'home-store');
  fs.mkdirSync(path.join(store, '.delivery'), { recursive: true });
  const cosBeads = path.join(base, 'cos-own-beads');
  const binDir = bin(uv ? {} : { uv: null });
  const bdLog = path.join(base, 'bd-env.log');
  // the fake bd (unless the case has none), logging the BEADS_DIR it was run with: the Chief of Staff's own database must never reach it
  if (bd) fs.writeFileSync(path.join(binDir, 'bd'), `#!/bin/sh\necho "BEADS_DIR=$BEADS_DIR" >> "${bdLog}"\nexec "${process.execPath}" "${FAKE_BD}" "$@"\n`, { mode: 0o755 });
  else fs.unlinkSync(path.join(binDir, 'bd'));
  const config = claudeConfig({ installed: null });
  const env = {
    ...(process.env.DELIVERY_SEAL_ACTIVE ? { DELIVERY_SEAL_ACTIVE: process.env.DELIVERY_SEAL_ACTIVE } : {}),
    ...(process.env.DELIVERY_UNSEALED_TEST_RUN ? { DELIVERY_UNSEALED_TEST_RUN: process.env.DELIVERY_UNSEALED_TEST_RUN } : {}),
    PATH: `${binDir}${path.delimiter}/bin`, HOME: base, CLAUDE_CONFIG_DIR: config, BD_FAKE_STORE: path.join(base, 'bd-store.json'),
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test',
    ...(role ? { DELIVERY_ROLE: role, DELIVERY_ROLE_ID: role, BEADS_DIR: cosBeads, ...(home ? { DELIVERY_PROJECT_ROOT: path.join(base, home) } : {}), DELIVERY_HOST: 'laptop' } : {}),
  };
  const id = 'dec-chief-of-staff-000200';
  const calls = [];
  const verifyRecord = (root, rid) => {
    calls.push([root, rid]);
    if (path.resolve(root) !== store || rid !== id) return { ok: false, code: 'not_found', error: `record ${rid} was not found`, chain: [] };
    if (!ok) return { ok: false, code: 'history_rewritten', error: 'records/chief-of-staff: history rewritten', chain: [] };
    return { ok: true, id, chain: [
      { id, kind: 'decision', by: { instance: by, role: by, host: 'laptop' }, scope: { beads: [], labels: [], initiatives: [] }, statement: statement || `The owner asks the chief of staff to onboard the product garden at ${project}.`, quote },
      { id: 'in-laptop-000300', kind: 'input', source, text: quote },
    ] };
  };
  const installs = [];
  const exec = (cmd, args, o) => { installs.push({ cmd: path.basename(cmd), args, cwd: o.cwd }); return { ok: true, out: '', err: '' }; };
  const go = (extra = []) => {
    const out = [];
    // the session that runs it (lib/session-identity.js reads it from the processes above; given in code here)
    const identity = role ? { kind: 'role', instance: role, roleId: role, projectRoot: path.join(base, home), roleDir: path.join(base, `${home}-team`, role) } : { kind: 'none' };
    const code = S.main(['--project', project, '--host', 'laptop', '--owner-record', id, '--record-project', store, ...extra], { env, write: (x) => out.push(x), apply: { cwd: base, verifyRecord, exec, identity } });
    return { code, out: out.join('') };
  };
  const tree = () => { const all = []; const walk = (d) => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, n.name); all.push(p); if (n.isDirectory() && n.name !== 'node_modules') walk(p); } }; walk(base); return all.filter((p) => !p.startsWith(config) && !p.startsWith(binDir)).sort(); };
  const identity = role ? { kind: 'role', instance: role, roleId: role, projectRoot: path.join(base, home), roleDir: path.join(base, `${home}-team`, role) } : { kind: 'none' };
  return { base, project, store, id, env, go, calls, installs, bdLog, cosBeads, tree, identity };
}

test('onboard: from the Chief of Staff\'s session, a verified record naming the product puts a team in place with no terminal and starts no session', () => {
  const c = onboardCase();
  const r = c.go();
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(c.calls.map((x) => x[0]), c.calls.map(() => c.store), 'the record is read from the named store only');
  assert.match(r.out, /on the owner's record dec-chief-of-staff-000200 \(\S+home-store\): the owner said "please onboard garden for me"; no terminal, no typed answer/);
  const { team, hosts } = manifestOf(c.project);
  assert.deepEqual(validateManifest(team, hosts), []);
  assert.equal(team.prefix, 'garden');
  assert.ok(fs.existsSync(path.join(c.project, '.beads', 'fake-config.json')), r.out);
  // the Chief of Staff's own database and project never reached bd
  assert.ok(fs.readFileSync(c.bdLog, 'utf8').split('\n').filter(Boolean).every((l) => l === 'BEADS_DIR='), fs.readFileSync(c.bdLog, 'utf8'));
  assert.ok(!fs.existsSync(c.cosBeads));
  const teamDir = path.join(c.base, 'garden-team');
  for (const i of ['product-manager', 'delivery-lead', 'builder']) {
    const dir = path.join(teamDir, i);
    assert.equal(readJson(path.join(dir, '.delivery-role.json')).instance, i);
    assert.equal(readJson(path.join(dir, '.claude', 'settings.local.json')).env.BEADS_DIR, path.join(c.project, '.beads'));
    assert.ok(r.out.includes(`cd ${dir} && claude --permission-mode auto --name ${i}@garden`), r.out);
  }
  // one Chief of Staff for all the owner's products: none is prepared for this one, and its manifest names the
  // project whose Chief of Staff answers for it (chief-of-staff-16)
  assert.equal(fs.existsSync(path.join(teamDir, 'chief-of-staff')), false);
  const cos = team.roles.find((x) => x.id === 'chief-of-staff');
  assert.equal(cos.retired, true);
  assert.equal(cos.served_by, path.join(c.base, 'home'), 'the onboarding session\'s own project root');
  assert.match(r.out, /manifest: the Chief of Staff role is retired and served by \S+home \(the Chief of Staff that onboarded it answers for it\)/);
  assert.doesNotMatch(r.out, /cd \S+chief-of-staff && claude/, 'no start command for a Chief of Staff');
  // the plugin for each role folder only, never for every project
  assert.deepEqual(c.installs.map((x) => [x.cmd, x.args.join(' '), x.cwd]), ['product-manager', 'delivery-lead', 'builder'].map((i) => ['claude', 'plugin install delivery@ai-augmentation-systems --scope local', path.join(teamDir, i)]));
  assert.match(r.out, /plugin: delivery@ai-augmentation-systems installed for this folder only \(local scope\)/);
  assert.match(r.out, /No session was started\. The Chief of Staff starts each one/);
  assert.doesNotMatch(r.out, /team is starting|launch/i);
});

test('onboard: no uv refuses before any write', () => {
  const c = onboardCase({ uv: false });
  const before = c.tree();
  const r = c.go();
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /refused: uv is missing \(not found on PATH\), and the delivery plugin needs it\. Nothing was written/);
  assert.deepEqual(c.tree(), before, 'no team.json, .beads or role folder');
  assert.deepEqual(c.installs, []);
  const ok = onboardCase();
  assert.equal(ok.go().code, 0);
  assert.ok(fs.existsSync(path.join(ok.project, '.delivery', 'team', 'team.json')));
});

test('onboard: no bd refuses before any write', () => {
  const c = onboardCase({ bd: false });
  const before = c.tree();
  const r = c.go();
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /refused: bd is missing \(not found on PATH\), and the team's work is tracked in it\. Nothing was written\. Fix: install beads so `bd` is on PATH/);
  assert.deepEqual(c.tree(), before, 'no team.json, .beads or role folder');
  assert.deepEqual(c.installs, []);
  const dry = c.go(['--dry-run']);
  assert.match(dry.out, /bd is missing \(not found on PATH\): a real run would stop here and write nothing/);
  assert.deepEqual(c.tree(), before);
});

test('onboard: a run again changes nothing, and a folder that already has the plugin is not installed again', () => {
  const c = onboardCase();
  assert.equal(c.go().code, 0);
  const teamDir = path.join(c.base, 'garden-team');
  fs.mkdirSync(path.join(c.env.CLAUDE_CONFIG_DIR, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(c.env.CLAUDE_CONFIG_DIR, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'delivery@ai-augmentation-systems': ['product-manager', 'delivery-lead', 'builder'].map((i) => ({ scope: 'local', projectPath: path.join(teamDir, i) })) } }));
  c.installs.length = 0;
  const r = c.go();
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(c.installs, []);
  assert.match(r.out, /product-manager: already prepared/);
  assert.match(r.out, /already installed for this folder/);
});

test('onboard: the record sets the preset and models it names; a flag that says otherwise is refused', () => {
  const c = onboardCase({ quote: 'onboard garden with the full preset and quality models' });
  const r = c.go();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /the record sets preset full, models quality/);
  const { team } = manifestOf(c.project);
  assert.ok(team.roles.some((x) => x.id === 'spike-researcher'), 'the full preset');
  const d = onboardCase({ quote: 'onboard garden with the full preset' });
  const before = d.tree();
  const x = d.go(['--preset', 'minimal']);
  assert.equal(x.code, 2);
  assert.match(x.out, /says the full preset, and --preset minimal was given/);
  assert.deepEqual(d.tree(), before);
  // "a full team" is not the full preset
  const e = onboardCase({ quote: 'onboard garden with a full team' });
  assert.equal(e.go().code, 0);
  assert.ok(!manifestOf(e.project).team.roles.some((x) => x.id === 'spike-researcher'));
});

// 0.65.24, the break form: the role is the session's, never DELIVERY_ROLE_ID on the command
test('onboard: a builder\'s session, or none, whose command says DELIVERY_ROLE_ID=chief-of-staff onboards nothing', () => {
  for (const [what, identity, want] of [['a builder\'s session', { kind: 'role', instance: 'builder-1', roleId: 'builder' }, /is the Chief of Staff's \(this session: builder\)/], ['no session', { kind: 'none' }, /is the Chief of Staff's/]]) {
    const c = onboardCase();
    const before = c.tree();
    const out = [];
    const env = { ...c.env, DELIVERY_ROLE: '', DELIVERY_ROLE_ID: 'chief-of-staff' };
    const code = S.main(['--project', c.project, '--host', 'laptop', '--owner-record', c.id, '--record-project', c.store], { env, write: (x) => out.push(x), apply: { cwd: c.base, verifyRecord: () => ({ ok: false, chain: [] }), exec: () => ({ ok: true }), identity } });
    assert.equal(code, 2, `${what}: ${out.join('')}`);
    assert.match(out.join(''), want, what);
    assert.deepEqual(c.tree(), before, `${what}: nothing written`);
  }
});

test('onboard: each refusal writes nothing and names its reason', () => {
  const cases = [
    [{ ok: false }, [], /the owner record is not taken: dec-chief-of-staff-000200 does not verify \(records\/chief-of-staff: history rewritten\)/],
    [{ source: 'agent' }, [], /rests on a agent message, not the owner's words/],
    [{ quote: 'do not onboard garden yet' }, [], /carries a negation/],
    [{ quote: 'yes install the front door' }, [], /does not ask to onboard a product/],
    [{ quote: 'onboard vault', statement: 'The owner asks to onboard vault.' }, [], /does not name the product being set up \(it must name garden\)/],
    [{ statement: 'The owner asks to onboard garden at /srv/other/garden.' }, [], /names \/srv\/other\/garden, another place than the product being set up/],
    [{ statement: 'The owner asks to onboard garden from https://github.com/someone/vault.' }, ['--product-repo', 'https://github.com/someone/garden'], /names https:\/\/github\.com\/someone\/vault, which is not the product being set up/],
    [{}, ['--record-project-wrong'], /does not verify \(record dec-chief-of-staff-000200 was not found\)/],
    [{ role: 'delivery-lead' }, [], /onboarding a product on the owner's record is the Chief of Staff's \(this session: .*delivery-lead.*\); message the Chief of Staff/],
    [{ role: 'builder' }, [], /is the Chief of Staff's/],
    [{ role: null }, [], /--owner-record is the Chief of Staff's, run in its session; in your own session run start\.js without it/],
    [{}, ['--launch'], /--launch starts sessions; onboarding on a record starts none/],
    [{}, ['--keep-alive'], /--keep-alive starts sessions/],
  ];
  for (const [o, extra, want] of cases) {
    const c = onboardCase(o);
    const before = c.tree();
    let argv = extra;
    if (extra[0] === '--record-project-wrong') {
      const other = path.join(c.base, 'plugin-store');
      fs.mkdirSync(path.join(other, '.delivery'), { recursive: true });
      argv = ['--record-project', other];
      before.push(other, path.join(other, '.delivery'));
      before.sort();
    }
    const r = c.go(argv);
    assert.equal(r.code, 2, `${JSON.stringify(o)} ${extra}: ${r.out}`);
    assert.match(r.out, want);
    assert.match(r.out, /nothing was written/);
    assert.deepEqual(c.tree(), before, `${JSON.stringify(o)}: nothing written`);
    assert.deepEqual(c.installs, []);
  }
});

test('onboard: a plugin install that fails stops the run and says so; the plain owner path installs per folder too, and prepares its own Chief of Staff', () => {
  const c = onboardCase();
  const out = [];
  const code = S.main(['--project', c.project, '--host', 'laptop', '--owner-record', c.id, '--record-project', c.store], { env: c.env, write: (x) => out.push(x), apply: { cwd: c.base, verifyRecord: (root, rid) => c.go && require('./start.js') && (path.resolve(root) === c.store ? { ok: true, id: rid, chain: [{ id: rid, kind: 'decision', by: { host: 'laptop' }, statement: 'onboard garden', quote: 'onboard garden' }, { kind: 'input', source: 'human', text: 'onboard garden' }] } : { ok: false, error: 'no' }), exec: () => ({ ok: false, out: '', err: 'marketplace ai-augmentation-systems not found' }), identity: c.identity } });
  assert.equal(code, 1, out.join(''));
  assert.match(out.join(''), /plugin: not installed: claude plugin install delivery@ai-augmentation-systems --scope local failed in \S+product-manager: marketplace ai-augmentation-systems not found/);
  // the owner's own session: no record, the questions are asked by /delivery:start as before, the Chief of Staff is prepared
  const base = mk('onboard-plain-');
  const project = path.join(base, 'acme');
  const r = start(['--project', project, '--host', 'laptop']);
  assert.equal(r.status, 0, r.out);
  assert.ok(fs.existsSync(path.join(base, 'acme-team', 'chief-of-staff', '.delivery-role.json')));
  // its own Chief of Staff, active, served by no other project
  const own = manifestOf(project).team.roles.find((x) => x.id === 'chief-of-staff');
  assert.ok(!own.retired && own.served_by === undefined, JSON.stringify(own));
  // plain setup installs the plugin for each prepared role folder, at local scope, as onboarding on a record does
  // no owner record in a plain run (its line is the onboarding path's); the plugin lines are exactly these four
  assert.doesNotMatch(r.out, /owner's record/);
  assert.deepEqual(r.out.split('\n').filter((l) => /plugin: /.test(l)).map((l) => l.trim()), Array(4).fill('plugin: delivery@ai-augmentation-systems installed for this folder only (local scope)'));
  assert.equal((r.out.match(/plugin: delivery@ai-augmentation-systems installed for this folder only \(local scope\)/g) || []).length, 4, r.out);
});

test('the plugin row: outside a role session the fix names claude plugin install --scope local; inside one it names plugin-local.js', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-'));
  fs.mkdirSync(path.join(cfg, 'plugins'));
  fs.writeFileSync(path.join(cfg, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: {} }));
  const S = require('./start.js');
  const row = (env) => S.pluginRow({ CLAUDE_CONFIG_DIR: cfg, ...env });
  assert.match(row({}).fix, /claude plugin install delivery@ai-augmentation-systems --scope local/);
  const inRole = row({ DELIVERY_ROLE: 'chief-of-staff', DELIVERY_ROLE_DIR: '/x/p-team/chief-of-staff' }).fix;
  assert.match(inRole, /plugin-local\.js install --dir '\/x\/p-team\/chief-of-staff'/);
  assert.doesNotMatch(inRole, /claude plugin install/);
});

test('--launch --keep-alive installs and starts nothing while the owner has stopped the team', () => {
  const { goalProject } = require('./testing/goal-fixture.js');
  const t = goalProject({ git: true });
  const rec = recordingClaude();
  const id = t.decide(t.say('stop everything'), 'stop everything', null);
  const s = require('./lib/goal.js').stopOnOwnerWords({ root: t.root, who: { root: t.root, roleId: 'chief-of-staff', instance: 'chief-of-staff' }, record: id, store: t.root });
  assert.equal(s.ok, true, JSON.stringify(s));
  // the launch reads the stop on the same clock that recorded it: under run-tests.js --clock the suite's clock is
  // moved, and start() builds its environment from nothing, so the offset is carried over by hand
  const sameClock = process.env.TEST_CLOCK_OFFSET_MS ? { TEST_CLOCK_OFFSET_MS: process.env.TEST_CLOCK_OFFSET_MS, NODE_OPTIONS: process.env.NODE_OPTIONS || '' } : {};
  const r = start(['--project', t.root, '--host', 'pc', '--launch', '--keep-alive', '--dry-run'], { env: { ...sameClock, DELIVERY_CLAUDE_BIN: rec.bin, SYSTEMCTL_LOG: path.join(rec.dir, 'systemctl.log') } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /launch: not started and no unit installed: the owner has paused the work/);
  // (the plugin installed for each role folder is no unit, and the pause does not hold setup)
  assert.doesNotMatch(r.out, /would start in|role unit/);
  // what is printed is the plugin install for each of the two role folders, and nothing else is to be installed
  assert.deepEqual(r.out.match(/would install \S+/g), Array(2).fill('would install delivery@ai-augmentation-systems'));
  assert.ok(!fs.existsSync(path.join(rec.dir, 'systemctl.log')));
});

test('plain setup installs the plugin for each prepared role folder at local scope and nothing else; a second run installs nothing more', () => {
  const base = mk('plain-install-');
  const log = path.join(base, 'plugin.log');
  const project = path.join(base, 'acme');
  const env = { FAKE_PLUGIN_LOG: log };
  const config = claudeConfig();
  const r = start(['--project', project, '--host', 'laptop'], { config, env });
  assert.equal(r.status, 0, r.out);
  const rows = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 4);
  for (const x of rows) assert.deepEqual(x.argv, ['plugin', 'install', 'delivery@ai-augmentation-systems', '--scope', 'local']);
  // the install ran in exactly these four role folders (no project root, no other folder)
  assert.deepEqual(rows.map((x) => path.relative(base, fs.realpathSync(x.cwd))).sort(), ['acme-team/builder', 'acme-team/chief-of-staff', 'acme-team/delivery-lead', 'acme-team/product-manager']);
  const again = start(['--project', project, '--host', 'laptop'], { config, env });
  assert.equal(again.status, 0, again.out);
  assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 4, 'folders that hold an install are left as they are');
});

test('--launch starts no role from a folder on another plugin version than the team\'s newest, and says the fix', () => {
  const base = mk('launch-mixed-');
  const project = path.join(base, 'acme');
  const config = claudeConfig();
  const rec = recordingClaude();
  assert.equal(start(['--project', project, '--host', 'laptop'], { config, env: { DELIVERY_CLAUDE_BIN: rec.bin } }).status, 0);
  const { writeInstalls } = require('./testing/installs.js');
  writeInstalls(config, [path.join(base, 'acme-team', 'chief-of-staff')], '100.0.0');
  const r = start(['--project', project, '--host', 'laptop', '--launch'], { config, env: { DELIVERY_CLAUDE_BIN: rec.bin } });
  // the Chief of Staff's folder holds the newest install, so it is the one that starts; the others are held
  assert.match(r.out, /chief-of-staff: started \(pid \d+\)/);
  assert.doesNotMatch(r.out, /chief-of-staff: not started/);
  assert.match(r.out, /product-manager: not started: .*has the delivery plugin 99\.0\.0 while the team's newest install is 100\.0\.0.*upgrade-teams\.js/);
  assert.ok(!fs.existsSync(path.join(rec.dir, 'product-manager.json')));
});

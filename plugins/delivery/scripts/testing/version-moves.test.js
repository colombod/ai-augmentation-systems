// The moves CI makes with the real claude (version-moves.js), with a made-up one: the script itself, every program of the
// plugin it starts, and that it fails when claude no longer does what the plugin rests on.
require('./role-env.js').clearRoleEnv();
require('./own-tmp.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync, execFileSync } = require('child_process');

const REPO = path.join(__dirname, '..', '..', '..', '..');
const PLUGIN = path.join(__dirname, '..', '..');
const linux = { skip: process.platform !== 'linux' };

// claude as 2.1.358 is seen to do it. fault: what a later one could do instead
const claude = (fault) => `#!/usr/bin/env node
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const fault = ${JSON.stringify(fault || '')}, a = process.argv.slice(2), at = fs.realpathSync(process.cwd());
if (a[0] === 'agents') { console.log('[]'); process.exit(0); }
const base = path.join(process.env.HOME, '.claude/plugins'), market = 'ai-augmentation-systems', clone = path.join(base, 'marketplaces', market);
const read = (f, or) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (err) { return or; } };
const put = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); };
const env = { ...process.env };
if (fault === 'transport') delete env.GIT_ALLOW_PROTOCOL;
const git = (...x) => execFileSync('git', x, { cwd: fs.existsSync(clone) ? clone : base, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const renew = () => { git('fetch', '-q', '--depth', '1', 'origin', 'main'); git('reset', '-q', '--hard', 'FETCH_HEAD'); };
if (a[1] === 'marketplace' && a[2] === 'add') {
  fs.mkdirSync(path.dirname(clone), { recursive: true });
  git('clone', '-q', '--depth', '1', a[3], clone);
  put(path.join(base, 'known_marketplaces.json'), { [market]: { source: { source: 'git', url: a[3] }, installLocation: clone } });
  process.exit(0);
}
if (a[1] === 'marketplace') { try { renew(); process.exit(0); } catch (err) { console.error('not refreshed'); process.exit(1); } }
const file = path.join(base, 'installed_plugins.json'), j = read(file, { version: 2, plugins: {} }), key = a[2];
const rest = (j.plugins[key] || []).filter((e) => e.projectPath !== at);
if (a[1] === 'uninstall') { j.plugins[key] = rest; put(file, j); process.exit(0); }
if (fault !== 'no-renewal') try { renew(); } catch (err) { if (fault === 'refuses') process.exit(1); }
const src = path.join(clone, 'plugins/delivery'), version = read(path.join(src, '.claude-plugin/plugin.json')).version;
const to = path.join(base, 'cache', market, 'delivery', version);
if (!fs.existsSync(to)) fs.cpSync(src, to, { recursive: true });
j.plugins[key] = [...rest, { scope: 'local', projectPath: at, version, installPath: to, gitCommitSha: git('rev-parse', 'HEAD'), lastUpdated: new Date().toISOString() }];
put(file, j);
`;

// a checkout as CI has it: one commit, no history, no branch. The sealed run hides the processes above a command, so the
// copy under test is told that no role session is there
const shared = {};
function checkout() {
  if (shared.dir) return shared;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'moves-src-'));
  const src = path.join(base, 'src');
  const to = path.join(src, 'plugins', 'delivery');
  for (const d of ['.claude-plugin', 'hooks', 'roles', 'scripts', 'skills', 'agents', 'templates', 'references']) fs.cpSync(path.join(PLUGIN, d), path.join(to, d), { recursive: true, filter: (f) => !/\.test\.js$/.test(f) });
  fs.appendFileSync(path.join(to, 'scripts', 'lib', 'session-identity.js'), "\nmodule.exports.identify = () => ({ kind: 'none' });\n");
  fs.mkdirSync(path.join(src, '.claude-plugin'));
  const { version } = JSON.parse(fs.readFileSync(path.join(to, '.claude-plugin', 'plugin.json'), 'utf8'));
  fs.writeFileSync(path.join(src, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'ai-augmentation-systems', plugins: [{ name: 'delivery', version, source: './plugins/delivery' }] }));
  const env = { ...process.env, ...require('./seated-team.js').GIT_ENV, GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, env, encoding: 'utf8' }).trim();
  git(src, 'init', '-q', '-b', 'main'); git(src, 'add', '-A'); git(src, 'commit', '-qm', 'zero'); git(src, 'commit', '-qm', 'one', '--allow-empty');
  const dir = path.join(base, 'checkout');
  git(base, 'clone', '-q', '--depth', '1', `file://${src}`, dir);
  git(dir, 'checkout', '-q', '--detach'); git(dir, 'branch', '-qD', 'main');
  return Object.assign(shared, { dir, sha: git(dir, 'rev-parse', 'HEAD') });
}
// the same commit with one program that ends in an error when it is loaded
function broken(file) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'moves-broken-')), 'checkout');
  const git = (...a) => execFileSync('git', a, { env: { ...process.env, ...require('./seated-team.js').GIT_ENV, GIT_CONFIG_GLOBAL: '/dev/null' }, encoding: 'utf8' }).trim();
  fs.cpSync(checkout().dir, dir, { recursive: true });
  const f = path.join(dir, 'plugins', 'delivery', 'scripts', file);
  fs.writeFileSync(f, `${fs.readFileSync(f, 'utf8')}\nthrow new Error('made up: ${file}');\n`);
  git('-C', dir, 'commit', '-qam', 'broken');
  return { dir, sha: git('-C', dir, 'rev-parse', 'HEAD') };
}
function moves({ fault, sum, gone, commit, load } = {}) {
  const c = load ? broken(load) : checkout();
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'moves-'));
  const body = claude(fault);
  fs.writeFileSync(path.join(d, 'claude'), body);
  fs.writeFileSync(path.join(d, 'pins'), `claude 1.0.0 ${sum || crypto.createHash('sha256').update(body).digest('hex')} - file://${d}/${gone ? 'gone' : 'claude'}\n`);
  const env = { ...process.env, RUNNER_TEMP: d, VERSION_MOVES_PINS: path.join(d, 'pins'), VERSION_MOVES_WAIT: '0', VERSION_MOVES_PRELOAD: path.join(d, 'no-directory.js') };
  delete env.VERSION_MOVES_CLAUDE;
  // the script's programs carry no mark of a test run (some of what it proves is off under one), so the request to the
  // service directory is stopped here: another test file of the same run listens on that port and counts what it hears
  fs.writeFileSync(env.VERSION_MOVES_PRELOAD, "if (/service-directory\\.js$/.test(process.argv[1] || '')) { console.log('{\"error\":\"no directory in this test\"}'); process.exit(0); }\n");
  const r = spawnSync(process.execPath, [path.join(__dirname, 'version-moves.js'), c.dir, commit || c.sha], { env, encoding: 'utf8', maxBuffer: 64 << 20 });
  const out = `${r.stdout}${r.stderr}`;
  assert.deepEqual(fs.readdirSync(d).sort(), ['claude', 'no-directory.js', 'pins'], 'what it made is removed');
  return { code: r.status, out, sha: c.sha, last: out.trim().split('\n').pop(), ok: [...out.matchAll(/^version-moves: step (\S+) ok$/gm)].map((m) => m[1]) };
}

test('version moves: the whole machine goes up, down and up again, each step by the plugin\'s own programs', linux, () => {
  const r = moves();
  assert.equal(r.code, 0, r.out);
  assert.equal(r.last, `version-moves: proven for ${r.sha}`);
  assert.deepEqual(r.ok, ['tool', 'the-way-back-loads', 'up-without-a-target', 'a-target-nobody-opened', 'down-with-one-folder-failing', 'held-over-a-later-pass', 'a-held-project', 'no-network', 'up-by-the-job']);
});

test('version moves: a claude that no longer renews first, or no longer installs without a transport, fails the run and says what rests on it', linux, () => {
  for (const [fault, why] of [
    ['transport', /claude plugin update without a git transport no longer installs what the marketplace's copy holds/],
    ['refuses', /claude plugin update without a git transport no longer installs/],
    ['no-renewal', /claude plugin update no longer renews the marketplace's copy first/],
  ]) {
    const r = moves({ fault });
    assert.equal(r.code, 1, r.out);
    assert.match(r.last, why);
    assert.deepEqual(r.ok, []);
  }
});

test('version moves: a release whose break glass command or automatic job does not load is stopped, and the run says which', linux, () => {
  for (const [load, what] of [['break-glass.js', 'the break glass command'], ['watchdog.js', 'the automatic job']]) {
    const r = moves({ load });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, new RegExp(`^version-moves: failed for ${r.sha}: ${what} \\(scripts/${load}\\) of this commit does not load or answer: `, 'm'));
    assert.deepEqual(r.ok, ['tool']);
  }
});

test('version moves: another commit or a wrong checksum fails; a claude that cannot be downloaded is not proven', linux, () => {
  const other = moves({ commit: 'a'.repeat(40) });
  assert.equal(other.code, 1, other.out);
  assert.match(other.last, /the checkout is not at the commit under test$/);
  const sum = moves({ sum: '0'.repeat(64) });
  assert.equal(sum.code, 1, sum.out);
  assert.match(sum.last, /claude 1\.0\.0 does not match its checksum$/);
  const gone = moves({ gone: true });
  assert.equal(gone.code, 0, gone.out);
  assert.match(gone.last, /^version-moves: not proven for .*: claude 1\.0\.0 could not be downloaded$/);
});

const WORKFLOW = path.join(REPO, '.github', 'workflows', 'delivery-version-moves.yml');
test('version moves: the job asks for no secret and no write access, and runs for the files it covers', { skip: !fs.existsSync(WORKFLOW) && 'not a checkout of the repository' }, () => {
  const text = fs.readFileSync(WORKFLOW, 'utf8');
  assert.match(text, /^permissions:\n {2}contents: read\n\n/m);
  assert.equal((text.match(/^\s*permissions:/gm) || []).length, 1);
  assert.doesNotMatch(text, /secrets\b|github\.token|GITHUB_TOKEN|: *write\b|write-all|pull_request_target/);
  assert.match(text, /persist-credentials: false/);
  assert.match(text, /^ {4}timeout-minutes: \d+$/m);
  // the same actions as the first setup
  const uses = (t) => t.match(/uses: .*/g);
  assert.deepEqual(uses(text), uses(fs.readFileSync(path.join(path.dirname(WORKFLOW), 'delivery-first-setup.yml'), 'utf8')));
  const [covered, again] = [...text.matchAll(/^ {4}paths:\n((?: {6}- .*\n)+)/gm)].map((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
  assert.ok(covered.length > 5);
  assert.deepEqual(again, covered, 'before a merge as after it');
  for (const f of covered) assert.ok(fs.existsSync(path.join(REPO, f.replace(/\*$/, '.js'))), `${f} is not there`);
});

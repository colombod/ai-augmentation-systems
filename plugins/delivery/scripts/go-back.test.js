// The machine held on one version (lib/version-target.js): a marketplace in git, the plugin's own scripts at three
// commits, and a made-up `claude` on PATH that installs as Claude Code does (a cached copy of a version is taken as it
// is). The commands run as programs of their own wherever the sealed run lets them.
require('./testing/role-env.js').clearRoleEnv();
require('./testing/own-tmp.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { appendEntry } = require('./lib/chain.js');
// the plugin as it is once a version can be gone back to: the lowest one is set in the text, here and in the marketplace
const withFloor = (text) => { assert.match(text, /^const FLOOR = .*;$/m); return text.replace(/^const FLOOR = .*;$/m, "const FLOOR = '0.65.72';"); };
const TARGET = path.join('scripts', 'lib', 'version-target.js');
const load = require.extensions['.js'];
require.extensions['.js'] = (m, file) => (file === path.join(__dirname, '..', TARGET) ? m._compile(withFloor(fs.readFileSync(file, 'utf8')), file) : load(m, file));
const VT = require('./lib/version-target.js');
const TV = require('./lib/team-versions.js');
const FP = require('./testing/fake-procs.js');

const PLUGIN = path.join(__dirname, '..');
const GIT = { ...process.env, ...require('./testing/seated-team.js').GIT_ENV, GIT_CONFIG_GLOBAL: '/dev/null' };
const git = (cwd, ...a) => execFileSync('git', a, { cwd, env: GIT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const put = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); };

const CLAUDE = `#!/usr/bin/env node
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const c = process.env.CLAUDE_CONFIG_DIR, a = process.argv.slice(2), at = fs.realpathSync(process.cwd());
const read = (f, or) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (err) { return or; } };
if (a[0] === 'agents') { console.log(JSON.stringify(read(path.join(c, 'sessions.json'), []))); process.exit(0); }
if (a[0] !== 'plugin') process.exit(9);
fs.appendFileSync(path.join(c, 'calls'), a.slice(1).join(' ') + ' in ' + at + '\\n');
const clone = path.join(c, 'plugins/marketplaces/ai-augmentation-systems');
const git = (...x) => execFileSync('git', x, { cwd: clone, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
if (a[1] === 'marketplace') { git('fetch', '-q', '--depth', '1', 'origin', 'main'); git('reset', '-q', '--hard', 'FETCH_HEAD'); process.exit(0); }
if (read(path.join(c, 'fail.json'), []).includes(at)) process.exit(1);
// as Claude Code 2.1.358 does: both verbs renew the marketplace's copy first, and go on with what is there when git cannot
try { git('fetch', '-q', '--depth', '1', 'origin', 'main'); git('reset', '-q', '--hard', 'FETCH_HEAD'); } catch (err) { /* not refreshed */ }
const file = path.join(c, 'plugins/installed_plugins.json'), j = read(file, { version: 2, plugins: {} }), key = 'delivery@ai-augmentation-systems';
const src = path.join(clone, 'plugins/delivery'), version = read(path.join(src, '.claude-plugin/plugin.json')).version;
const to = path.join(c, 'plugins/cache/ai-augmentation-systems/delivery', version);
if (!fs.existsSync(to)) fs.cpSync(src, to, { recursive: true });
const was = (j.plugins[key] || []).find((e) => e.projectPath === at);
if (!was || was.version !== version) j.plugins[key] = [...(j.plugins[key] || []).filter((e) => e !== was), { scope: 'local', projectPath: at, version, installPath: to, gitCommitSha: git('rev-parse', 'HEAD'), lastUpdated: new Date().toISOString() }];
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(j));
`;

// the marketplace, made once: old (0.99.1), twin (0.99.1 again, with another text) and now (0.99.2)
const shared = {};
function market() {
  if (shared.src) return shared;
  const src = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'market-')), 'src');
  const to = path.join(src, 'plugins', 'delivery');
  for (const d of ['.claude-plugin', 'hooks', 'roles', 'scripts', 'skills', 'agents', 'templates', 'references']) fs.cpSync(path.join(PLUGIN, d), path.join(to, d), { recursive: true, filter: (f) => !/\.test\.js$/.test(f) });
  put(path.join(to, TARGET), withFloor(fs.readFileSync(path.join(to, TARGET), 'utf8')));
  git(path.dirname(src), 'init', '-q', '-b', 'main', src);
  const at = (version, text) => {
    put(path.join(to, '.claude-plugin', 'plugin.json'), { name: 'delivery', version });
    put(path.join(src, '.claude-plugin', 'marketplace.json'), { name: 'ai-augmentation-systems', plugins: [{ name: 'delivery', version, source: './plugins/delivery' }] });
    put(path.join(to, 'README.md'), text);
    git(src, 'add', '-A'); git(src, 'commit', '-qm', text);
    return git(src, 'rev-parse', 'HEAD');
  };
  return Object.assign(shared, { src, old: at('0.99.1', 'old'), twin: at('0.99.1', 'twin'), now: at('0.99.2', 'now') });
}

// a machine with two projects of two roles each, every folder on the newest; run(script, ...args): as a program
function machine() {
  const m = market();
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'machine-')));
  const config = path.join(base, 'config');
  const clone = path.join(config, 'plugins', 'marketplaces', 'ai-augmentation-systems');
  fs.mkdirSync(path.dirname(clone), { recursive: true });
  git(base, 'clone', '-q', '--depth', '1', `file://${m.src}`, clone);
  put(path.join(config, 'plugins', 'known_marketplaces.json'), { 'ai-augmentation-systems': { source: { source: 'github', repo: 'example/market' }, installLocation: clone } });
  put(path.join(base, 'bin', 'claude'), CLAUDE);
  fs.chmodSync(path.join(base, 'bin', 'claude'), 0o755);
  const env = { ...GIT, HOME: base, CLAUDE_CONFIG_DIR: config, XDG_STATE_HOME: path.join(base, 'state'), XDG_CONFIG_HOME: path.join(base, '.config'), PATH: `${path.join(base, 'bin')}:${process.env.PATH}`, DELIVERY_HOST: 'pc' };
  Object.assign(process.env, { HOME: base, CLAUDE_CONFIG_DIR: config, XDG_STATE_HOME: env.XDG_STATE_HOME, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME });
  const team = json(path.join(__dirname, 'testing', 'manifest', 'team.json'));
  const roots = {};
  const dirs = {};
  for (const name of ['acme', 'garden']) {
    const root = roots[name] = path.join(base, name);
    put(path.join(root, '.delivery', 'team', 'team.json'), { ...team, project: name, prefix: name, roles: team.roles.filter((r) => ['chief-of-staff', 'product-manager'].includes(r.id)) });
    fs.copyFileSync(path.join(__dirname, 'testing', 'manifest', 'hosts.json'), path.join(root, '.delivery', 'team', 'hosts.json'));
    git(root, 'init', '-q'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'team');
    for (const id of ['chief-of-staff', 'product-manager']) {
      dirs[`${name}/${id}`] = path.join(base, `${name}-team`, id);
      put(path.join(dirs[`${name}/${id}`], '.delivery-role.json'), { instance: id, role: id, project_root: root });
    }
  }
  const HM = require('./lib/host-manager.js');
  put(HM.hostFile(env, base), { teams: Object.values(roots) });
  const s = { ...m, base, config, clone, env, roots, dirs };
  s.upgrade = () => require('./upgrade-teams.js').main([], { env, cwd: base, home: base, procs: FP.noSession(), config, runDeps: { exec: () => 'inactive', ps: () => '' }, bin: path.join(base, 'bin', 'claude') });
  s.on = () => Object.fromEntries(Object.entries(dirs).map(([k, d]) => [k, (TV.folderInstall(TV.installs(config).entries || [], d) || {}).version]));
  s.all = (v) => Object.fromEntries(Object.keys(dirs).map((k) => [k, v]));
  s.calls = () => { try { return fs.readFileSync(path.join(config, 'calls'), 'utf8').trim().split('\n'); } catch (err) { return []; } };
  s.file = path.join(env.XDG_STATE_HOME, 'delivery', 'host-manager', 'target.json');
  s.ledger = path.join(env.XDG_STATE_HOME, 'delivery', 'break-glass', 'ledger.ndjson');
  s.open = (id, target) => appendEntry(s.ledger, { type: 'open', id, at: '2026-12-25T10:00:00Z', action: 'go-back', target });
  // what break glass does: the opening, then the target
  s.back = (commit = m.old, version = '0.99.1', id = 'bg-1') => { s.open(id, { commit, version }); return VT.setTarget(config, { commit, version, reason: 'the newest one is wrong', opening: id, since: '2026-12-25T10:00:00Z' }); };
  s.pass = (at, deps = {}) => require('./watchdog.js').autoUpgrade(roots.acme, { env, home: base, now: at, deps: { upgradeDeps: { identity: { kind: 'none' }, runDeps: { exec: () => 'inactive', ps: () => '' }, bin: path.join(base, 'bin', 'claude') }, ...deps } }).join('\n');
  const r = s.upgrade();
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(s.on(), s.all('0.99.2'));
  fs.rmSync(path.join(config, 'calls'));
  return s;
}

test('go back: every folder goes down to the target with no refresh, prepared by that version, and up again once it is ended', () => {
  const s = machine();
  assert.equal(s.back(), null);
  const r = s.upgrade();
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(s.on(), s.all('0.99.1'));
  assert.match(r.out, /acme\/chief-of-staff: taken back to 0\.99\.1/);
  assert.ok(Object.values(s.dirs).every((d) => TV.preparedWith(d) === '0.99.1'));
  assert.ok(!s.calls().some((c) => /^marketplace/.test(c)), 'the marketplace is not refreshed');
  assert.equal(TV.installs(s.config).entries[0].sha, s.old);
  assert.equal(TV.startProblem(s.roots.acme, s.dirs['acme/chief-of-staff'], { config: s.config }), null);
  // versions.js, as a program
  const v = spawnSync(process.execPath, [path.join(s.config, 'plugins', 'cache', 'ai-augmentation-systems', 'delivery', '0.99.1', 'scripts', 'versions.js')], { cwd: s.base, env: s.env, encoding: 'utf8' });
  assert.match(v.stdout + v.stderr, /released: 0\.99\.1 \(the version the owner went back to\)/);
  // the owner ends it
  appendEntry(s.ledger, { type: 'close', id: 'bg-1' });
  assert.match(VT.readTarget().ignored, /the owner ended it/);
  VT.endTarget();
  assert.equal(VT.readTarget(), null);
  assert.equal(s.upgrade().code, 0);
  assert.deepEqual(s.on(), s.all('0.99.2'));
});

test('a target file that no opening names is ignored and said, one that cannot be read or matched stops every install and no start', () => {
  const s = machine();
  const target = { commit: s.old, version: '0.99.1', reason: 'x', opening: 'bg-1', since: 'x' };
  const said = () => { const t = VT.readTarget(); return t.ignored ? `ignored: ${t.ignored}` : t.bad ? `bad: ${t.bad}` : 'target'; };
  put(s.file, target);
  assert.match(said(), /^ignored: .*no opening of break glass on record names it/);
  s.open('bg-1', { commit: s.now, version: '0.99.1' });
  assert.match(said(), /^ignored: .*no opening/, 'the opening is for another commit');
  assert.match(s.upgrade().out, /is ignored: no opening/);
  assert.deepEqual(s.on(), s.all('0.99.2'));
  assert.ok(s.calls().some((c) => /^marketplace/.test(c)), 'as with no target');
  put(s.file, { ...target, opening: 'bg-2' });
  s.open('bg-2', { commit: s.old, version: '0.99.1' });
  assert.equal(said(), 'target');
  put(s.file, { ...target, opening: 'bg-3', version: '0.50.0' });
  s.open('bg-3', { commit: s.old, version: '0.50.0' });
  assert.match(said(), /^ignored: .*below/);
  // not readable: a newer release is out, and nothing moves
  fs.rmSync(path.join(s.config, 'calls'));
  const whole = fs.readFileSync(s.ledger, 'utf8');
  const frozen = {
    'cannot be read': () => put(s.file, '{ half'),
    'is not whole': () => put(s.file, { ...target, commit: 'main' }),
    'cannot be matched': () => { put(s.file, { ...target, opening: 'bg-9' }); put(s.ledger, whole.replace('go-back', 'go-bakk')); },
  };
  for (const [why, make] of Object.entries(frozen)) {
    make();
    assert.match(said(), new RegExp(`^bad: nothing is installed.*${why}`));
    const r = s.upgrade();
    assert.equal(r.code, 1);
    assert.match(r.out, new RegExp(why));
    const line = s.pass('2026-12-25T11:00:00Z').split('\n').filter((l) => /nothing is installed/.test(l));
    assert.equal(line.length, 1, 'one line in the job');
    assert.equal(TV.startProblem(s.roots.acme, s.dirs['acme/chief-of-staff'], { config: s.config }), null);
  }
  assert.deepEqual(s.calls(), []);
});

test('one folder that fails is named, starts nothing until it is level, and is tried at every pass; the others are level', () => {
  const s = machine();
  s.back();
  const bad = s.dirs['garden/chief-of-staff'];
  put(path.join(s.config, 'fail.json'), [bad]);
  put(path.join(s.config, 'sessions.json'), []);
  const out = s.pass('2026-12-25T11:00:00Z');
  assert.deepEqual(s.on(), { ...s.all('0.99.1'), 'garden/chief-of-staff': '0.99.2' });
  assert.match(out, new RegExp(`still on 0\\.99\\.2: ${bad} \\(no session is open there; none is started from it\\)`));
  assert.match(TV.startProblem(s.roots.garden, bad, { config: s.config }), /while the version the owner went back to is 0\.99\.1/);
  const tries = () => s.calls().filter((c) => c.endsWith(bad)).length;
  assert.equal(tries(), 1);
  s.pass('2026-12-25T11:05:00Z');
  assert.equal(tries(), 2, 'no retry delay');
  put(path.join(s.config, 'fail.json'), []);
  s.pass('2026-12-25T11:10:00Z');
  assert.deepEqual(s.on(), s.all('0.99.1'));
  assert.ok(!s.calls().some((c) => /^marketplace/.test(c)));
});

test('one folder left behind does not keep the newer code going: the job, the launcher and the role gate run the target', () => {
  const s = machine();
  put(path.join(s.config, 'fail.json'), [s.dirs['garden/chief-of-staff']]);
  const W = require('./watchdog.js');
  const job = path.join(s.roots.acme, '.delivery', 'watchdog', 'job.js');
  // the job's file as the release before this one left it
  put(job, W.shimBody(s.roots.acme, '/gone', s.config));
  s.back();
  s.upgrade();
  const L = require('./lib/launcher.js');
  assert.equal(path.basename(L.resolveInstalledRoot({ project: s.roots.garden, atInstall: null, configDir: s.config })), '0.99.1');
  // the launcher that prepare-role wrote, as a program: each version's versions.js knows its own place
  const said = spawnSync(process.execPath, [path.join(s.roots.acme, '.delivery', 'bin', 'delivery.js'), 'versions.js'], { cwd: s.base, env: s.env, encoding: 'utf8' });
  assert.match(said.stdout + said.stderr, /cache\/ai-augmentation-systems\/delivery\/0\.99\.1\/scripts\/upgrade-teams\.js/);
  for (const f of [job, path.join(s.roots.acme, '.delivery', 'bin', 'role-gate.js')]) assert.ok(fs.readFileSync(f, 'utf8').includes(L.RESOLVER), f);
});

test('prepare-role brings the project\'s job file up to date, keeps the paths in it, and leaves a file a person changed', () => {
  const s = machine();
  const W = require('./watchdog.js');
  const job = path.join(s.roots.acme, '.delivery', 'watchdog', 'job.js');
  const want = W.shimBody(s.roots.acme, '/was/here', s.config);
  const OLD = json(path.join(__dirname, 'testing', 'old-unit-bodies.json')).shim[0];
  const old = OLD.split('/ROOT/alpha').join(s.roots.acme).replace(/^const AT_INSTALL = .*$/m, 'const AT_INSTALL = "/was/here";').replace(/^const AT_CONFIG = .*$/m, `const AT_CONFIG = ${JSON.stringify(s.config)};`);
  // the program itself refuses in the sealed run, which hides who runs it: the function the upgrade calls
  const prepare = () => require('./prepare-role.js').prepareRole({ projectRoot: s.roots.acme, instance: 'chief-of-staff', teamDir: path.join(s.base, 'acme-team'), pluginRoot: PLUGIN, env: s.env, refresh: true, identity: { kind: 'none' } }).files.join('\n');
  put(job, old);
  assert.notEqual(old, want);
  prepare();
  assert.equal(fs.readFileSync(job, 'utf8'), want);
  put(job, `${old}// mine\n`);
  assert.match(prepare(), /job file is left as it is/);
  assert.equal(fs.readFileSync(job, 'utf8'), `${old}// mine\n`);
});

test('a session on another version than the target is old, newer or not; with no target only a lower one is', () => {
  const s = machine();
  const cwd = s.dirs['acme/product-manager'];
  const live = [{ cwd, sessionId: 'a', status: 'idle', pid: 5 }];
  const old = (loaded) => TV.snapshot({ roots: [s.roots.acme], config: s.config, live, loadedOf: () => loaded, narrow: true }).products[0].folders.find((x) => x.dir === cwd).session.old;
  assert.deepEqual([old('0.99.1'), old('0.99.2'), old('0.99.3')], [true, false, false]);
  s.back();
  assert.deepEqual([old('0.99.0'), old('0.99.1'), old('0.99.2')], [true, false, true]);
  const { assess } = require('./lib/team-revive.js');
  const team = json(path.join(s.roots.acme, '.delivery', 'team', 'team.json'));
  const stale = (loaded) => assess(require('./team-revive.js').gather(s.roots.acme, team, { env: s.env, home: s.base, live, bd: { list: () => [] }, prs: [], loadedVersion: () => loaded, unitOf: () => null, paused: { paused: false } })).stale.map((x) => `${x.instance} ${x.stale.version} to ${x.stale.installed}`);
  assert.deepEqual(stale('0.99.2'), ['product-manager 0.99.2 to 0.99.1']);
  assert.deepEqual(stale('0.99.1'), []);
});

test('the version a session loaded, going down: one begun between the install and the preparation has the newer settings', () => {
  const s = machine();
  s.back();
  const dir = s.dirs['acme/product-manager'];
  s.upgrade();
  const m = json(path.join(dir, '.delivery-role.json'));
  const t = (min) => new Date(Date.parse('2026-12-25T10:00:00Z') + min * 60e3).toISOString();
  put(path.join(dir, '.delivery-role.json'), { ...m, plugin_installs: [{ version: '0.99.2', at: t(0), prepared: t(1) }, { version: '0.99.1', at: t(10), prepared: t(20) }] });
  const loaded = (min) => TV.loadedVersion(s.config, { loadedInstalled: () => false })({ dir }, { startedAt: Date.parse(t(min)) }, '0.99.1');
  assert.deepEqual([loaded(5), loaded(15), loaded(25)], ['0.99.2', '0.99.2', '0.99.1']);
});

test('an altered cached copy of the target is put right from git before it is used; the same version from another commit is refused', () => {
  const s = machine();
  s.back();
  s.upgrade();
  VT.endTarget();
  s.upgrade();
  const cached = path.join(s.config, 'plugins', 'cache', 'ai-augmentation-systems', 'delivery', '0.99.1');
  fs.appendFileSync(path.join(cached, 'scripts', 'versions.js'), '// altered\n');
  put(path.join(cached, 'skills', 'more', 'SKILL.md'), 'added');
  put(path.join(cached, '.orphaned_at'), '1');
  assert.equal(VT.setTarget(s.config, { commit: s.old, version: '0.99.1', reason: 'x', opening: 'bg-1' }), null);
  assert.equal(s.upgrade().code, 0);
  assert.deepEqual(s.on(), s.all('0.99.1'));
  assert.doesNotMatch(fs.readFileSync(path.join(cached, 'scripts', 'versions.js'), 'utf8'), /altered/);
  assert.ok(!fs.existsSync(path.join(cached, 'skills', 'more')) && fs.existsSync(path.join(cached, '.orphaned_at')));
  // every folder has 0.99.1 now, and another commit has that number too
  assert.match(s.back(s.twin, '0.99.1', 'bg-2'), /has 0\.99\.1 from another commit .*a version number of its own/);
  assert.match(s.back(s.now, '0.99.1', 'bg-3'), /holds version 0\.99\.2, not 0\.99\.1/);
  assert.match(s.back('a'.repeat(40), '0.99.1', 'bg-4'), /could not be fetched/);
  assert.equal(VT.readTarget().commit, s.old, 'a refused one changes nothing');
});

test('the copy moved off the target between two installs is put back; the network gone halfway changes nothing', () => {
  const s = machine();
  s.back();
  fs.renameSync(s.src, `${s.src}.off`);
  try {
    // something else moves the copy after the first install
    const real = path.join(s.base, 'bin', 'claude');
    fs.appendFileSync(real, `if (fs.readFileSync(path.join(c, 'calls'), 'utf8').trim().split('\\n').length === 1) git('reset', '-q', '--hard', '${s.now}');\n`);
    const r = s.upgrade();
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(s.on(), s.all('0.99.1'));
  } finally { fs.renameSync(`${s.src}.off`, s.src); }
});

test('the owner ends it while a run is under way: that run changes no further folder', () => {
  const s = machine();
  s.back();
  fs.appendFileSync(path.join(s.base, 'bin', 'claude'), `fs.rmSync(${JSON.stringify(s.file)}, { force: true });\n`);
  const r = s.upgrade();
  assert.equal(r.code, 1);
  assert.equal(Object.values(s.on()).filter((v) => v === '0.99.1').length, 1);
  assert.match(r.out, /not changed: which version this machine is held on changed during this run/);
});

test('a held project and a retired role with an open session: what remains is said exactly', () => {
  const s = machine();
  const edit = (name, f) => { const p = path.join(s.roots[name], '.delivery', 'team', 'team.json'); put(p, f(json(p))); };
  edit('garden', (t) => ({ ...t, permission_mode: 'bypassPermissions' }));
  edit('acme', (t) => ({ ...t, roles: t.roles.map((r) => (r.id === 'product-manager' ? { ...r, retired: true } : r)) }));
  put(path.join(s.config, 'sessions.json'), [{ cwd: s.dirs['acme/product-manager'], sessionId: 'a', status: 'busy', pid: 77 }, { cwd: s.dirs['garden/chief-of-staff'], sessionId: 'b', status: 'idle', pid: 78 }]);
  s.back();
  const out = s.pass('2026-12-25T11:00:00Z').split('\n');
  assert.deepEqual(s.on(), { 'acme/chief-of-staff': '0.99.1', 'acme/product-manager': '0.99.2', 'garden/chief-of-staff': '0.99.2', 'garden/product-manager': '0.99.2' });
  const still = out.filter((l) => /still on/.test(l)).sort();
  assert.deepEqual(still, [
    `Upgrade: still on 0.99.2: ${s.dirs['acme/product-manager']} (a session is open there: busy, pid 77; none is started from it).`,
    `Upgrade: still on 0.99.2: ${s.dirs['garden/chief-of-staff']} (a session is open there: idle, pid 78; none is started from it).`,
    `Upgrade: still on 0.99.2: ${s.dirs['garden/product-manager']} (no session is open there; none is started from it).`]);
  assert.match(out.join('\n'), /project garden is held back: .*bypassPermissions/);
});

test('while the machine is held, the hourly look compares no change of the plugin with the record: the copy is not on main', () => {
  const s = machine();
  const RR = require('./lib/release-record.js');
  const file = path.join(s.base, 'seen.json');
  const team = json(path.join(s.roots.acme, '.delivery', 'team', 'team.json'));
  put(path.join(s.roots.acme, '.delivery', 'team', 'team.json'), { ...team, product_github: 'example/market' });
  const look = () => { RR.tellOutside({ config: s.config, roots: [s.roots.acme], file, now: '2026-12-25T11:00:00Z', exec: () => '[]' }); return json(file).seen['example/market']; };
  assert.equal(look(), s.now);
  s.back(); s.upgrade();
  assert.equal(git(s.clone, 'rev-parse', 'HEAD'), s.old);
  assert.equal(look(), s.now);
});

// ---- the last version that worked ----
const quarter = (n) => new Date(Date.parse('2026-12-25T10:00:00Z') + n * 15 * 60e3).toISOString();

test('a version is kept from the first pass every folder is level on it, with the longest time it ran without a failure', () => {
  const s = machine();
  const good = () => { try { return json(path.join(path.dirname(s.file), 'good.json')); } catch (err) { return {}; } };
  const passes = (from, to, deps) => { let out = ''; for (let n = from; n <= to; n++) out = s.pass(quarter(n), deps); return out; };
  const H = 3600e3;
  assert.match(s.pass(quarter(0)), /A copy of version 0\.99\.2 is kept/);
  assert.doesNotMatch(s.pass(quarter(1)), /is kept/, 'said once');
  assert.deepEqual([good().now, good().list.map((g) => [g.version, g.commit, g.ran])], [s.now, [['0.99.2', s.now, H / 4]]]);
  // four hours of passes, a night asleep, then on: the night does not count
  passes(2, 16);
  assert.equal(good().list[0].ran, 4 * H);
  s.pass(quarter(60));
  assert.equal(good().list[0].ran, 4 * H);
  // one folder is not level: the count starts again, and the longest time stays
  const f = path.join(s.config, 'plugins', 'installed_plugins.json');
  const level = fs.readFileSync(f, 'utf8');
  fs.writeFileSync(f, level.replace('"version":"0.99.2"', '"version":"0.99.1"'));
  put(path.join(s.config, 'fail.json'), Object.values(s.dirs));
  s.pass(quarter(61));
  assert.equal(good().now, null);
  fs.writeFileSync(f, level);
  put(path.join(s.config, 'fail.json'), []);
  passes(62, 64);
  assert.deepEqual([good().list[0].run, good().list[0].ran], [H / 2, 4 * H]);
  // a pass that broke off, as the job tells it
  require('./watchdog.js').autoUpgrade(s.roots.acme, { env: s.env, home: s.base, now: quarter(65), broke: true, deps: { upgradeDeps: {} } });
  assert.equal(good().now, null);
  // an upgrade that fails ends the count, though every folder is on the version
  passes(66, 69);
  const tj = path.join(s.roots.acme, '.delivery', 'team', 'team.json');
  put(tj, { ...json(tj), note: 'changed' });
  let failed = 0;
  for (let n = 70; n <= 74; n++) { if (/cannot prepare/.test(s.pass(quarter(n), { upgradeDeps: { identity: { kind: 'none' }, prepare: () => { throw new Error('cannot prepare'); }, runDeps: { exec: () => 'inactive', ps: () => '' }, bin: path.join(s.base, 'bin', 'claude') } }))) { failed++; assert.equal(good().now, null); } }
  assert.ok(failed);
  assert.deepEqual(s.on(), s.all('0.99.2'));
});

const store = (s, ...a) => git(path.join(path.dirname(s.file), 'good.git'), ...a);
const run = (s, v, from, hours) => { const out = []; for (let n = from; n <= from + hours * 4; n++) out.push(...VT.passed(s.config, { snap: { released: v, products: [{ folders: [{ installed: v }] }] }, failed: false, at: quarter(n) })); return out.join(); };

test('the version to go back to: the newest earlier one that ran an hour without a failure, with its time, or that there is none', () => {
  const s = machine();
  const file = path.join(path.dirname(s.file), 'good.json');
  s.back(); s.upgrade();
  const readme = path.join(s.config, 'plugins', 'cache', 'ai-augmentation-systems', 'delivery', '0.99.1', 'README.md');
  fs.writeFileSync(readme, 'altered');
  assert.match(run(s, '0.99.1', 0, 0), /No copy of version 0\.99\.1 could be kept .*its installed files differ .*README\.md/);
  assert.ok(!fs.existsSync(file));
  fs.writeFileSync(readme, 'old');
  run(s, '0.99.1', 10, 0.75);
  assert.match(VT.lastGood('0.99.2').none, /no version earlier than 0\.99\.2 has run here for an hour/);
  run(s, '0.99.1', 14, 0);
  const g = VT.lastGood('0.99.2');
  assert.deepEqual([g.version, g.commit, g.ran], ['0.99.1', s.old, 3600e3]);
  assert.match(VT.lastGood('0.99.1').none, /none to go back to/, 'the one that runs is not earlier');
  // the present one, the newest earlier one that ran an hour, and the longest of the others
  const x = (version, c, hours) => ({ version, commit: c.repeat(40), ran: hours * 3600e3, run: 0, last: quarter(0) });
  put(file, { now: null, list: [x('0.99.0', 'a', 0.5), x('0.98.0', 'b', 2), x('0.97.0', 'c', 9), x('0.96.0', 'd', 5), x('0.99.9', 'e', 9)] });
  run(s, '0.99.1', 30, 0);
  assert.deepEqual(json(file).list.map((v) => v.version), ['0.99.1', '0.98.0', '0.97.0']);
  assert.match(VT.lastGood('0.99.1').none, /none to go back to/, 'one whose copy is gone is not offered');
  // what is kept no longer leaves the store; the version the machine is held on stays
  store(s, 'update-ref', `refs/good/${'f'.repeat(40)}`, store(s, 'rev-parse', `refs/good/${s.old}`));
  assert.equal(s.back(s.now, '0.99.2', 'bg-3'), null);
  run(s, '0.99.1', 31, 0);
  assert.deepEqual(store(s, 'for-each-ref', '--format=%(refname)').split('\n').sort(), [`refs/good/${s.old}`, `refs/good/${s.now}`].sort());
  // one folder on another version ends the count, though nothing failed
  VT.passed(s.config, { snap: { released: '0.99.1', products: [{ folders: [{ installed: '0.99.1' }, { installed: '0.99.2' }] }] }, failed: false, at: quarter(32) });
  assert.equal(json(file).now, null);
  // no version below the floor is offered
  const low = json(file); low.list = [{ ...low.list[0], version: '0.65.1', ran: 9 * 3600e3 }]; put(file, low);
  assert.ok(VT.lastGood('0.99.1').none);
});

test('setTarget keeps a copy of its own first: the marketplace can lose the commit with no network, and every folder still goes there', () => {
  const s = machine();
  s.back(); s.upgrade();
  assert.equal(s.back(s.now, '0.99.2', 'bg-2'), null);
  fs.rmSync(s.clone, { recursive: true });
  git(s.base, 'clone', '-q', '--depth', '1', '--revision', s.old, `file://${s.src}`, s.clone);
  fs.renameSync(s.src, `${s.src}.off`);
  try { const r = s.upgrade(); assert.equal(r.code, 0, r.out); } finally { fs.renameSync(`${s.src}.off`, s.src); }
  assert.deepEqual(s.on(), s.all('0.99.2'));
});

// what a fetch could change in the marketplace's copy
const copyState = (s) => [git(s.clone, 'for-each-ref'), git(s.clone, 'rev-parse', 'HEAD'), git(s.clone, 'status', '--porcelain'), fs.readFileSync(path.join(s.clone, '.git', 'shallow'), 'utf8'), git(s.clone, 'cat-file', '--batch-all-objects', '--batch-check'), fs.existsSync(path.join(s.clone, '.git', 'FETCH_HEAD'))];

test('with no target the marketplace\'s copy is only read: a version kept, or a target refused, leaves its refs, depth and objects as they were', () => {
  const s = machine();
  s.back(); s.upgrade();
  appendEntry(s.ledger, { type: 'close', id: 'bg-1' }); VT.endTarget();
  // as Claude Code takes it anew: one commit deep, without the commit that is installed
  fs.rmSync(s.clone, { recursive: true });
  fs.rmSync(path.join(path.dirname(s.file), 'good.git'), { recursive: true });
  git(s.base, 'clone', '-q', '--depth', '1', `file://${s.src}`, s.clone);
  const before = copyState(s);
  assert.match(run(s, '0.99.1', 0, 0), /A copy of version 0\.99\.1 is kept/);
  assert.equal(store(s, 'rev-parse', `refs/good/${s.old}`), s.old);
  assert.deepEqual(copyState(s), before);
  assert.match(s.back(s.twin, '0.99.9', 'bg-2'), /holds version 0\.99\.1, not 0\.99\.9/);
  assert.equal(VT.readTarget(), null);
  assert.deepEqual(copyState(s), before);
});

test('an install made by hand or by a setup while the machine is held gets the version it is held on, and none when that is not known', () => {
  const s = machine();
  const PL = require('./plugin-local.js');
  const dir = path.join(s.base, 'garden-team', 'builder');
  put(path.join(dir, '.delivery-role.json'), { instance: 'builder', role: 'builder', project_root: s.roots.garden });
  const at = () => (TV.folderInstall(TV.installs(s.config).entries || [], dir) || {}).version;
  const said = [];
  const byHand = (verb) => PL.main([verb, '--dir', dir], { env: s.env, cwd: dir, outside: true, bin: path.join(s.base, 'bin', 'claude'), identity: { kind: 'none' }, out: (l) => said.push(l), err: (l) => said.push(l) });
  const bySetup = () => require('./start.js').installForFolder(dir, { env: s.env });
  const gone = () => { const f = path.join(s.config, 'plugins', 'installed_plugins.json'); const j = json(f); for (const k of Object.keys(j.plugins)) j.plugins[k] = j.plugins[k].filter((e) => e.projectPath !== dir); put(f, j); };
  const newest = () => { git(s.clone, 'fetch', '-q', '--depth', '1', 'origin', 'main'); git(s.clone, 'reset', '-q', '--hard', 'FETCH_HEAD'); };
  assert.equal(byHand('install'), 0);
  assert.equal(at(), '0.99.2', 'with no target, the newest');
  assert.equal(s.back(), null);
  // the copy still stands on the newest: no upgrade ran since the target was set
  assert.equal(byHand('update'), 0, said.join());
  assert.equal(at(), '0.99.1');
  gone(); newest();
  assert.equal(byHand('install'), 0);
  assert.equal(at(), '0.99.1');
  gone(); newest();
  assert.deepEqual([bySetup().ok, at()], [true, '0.99.1']);
  gone();
  put(s.file, '{');
  assert.notEqual(byHand('install'), 0);
  assert.match(said.join(), /nothing is installed, because the file that says which version/);
  const r = bySetup();
  assert.equal(r.ok, false);
  assert.match(r.out, /nothing is installed, because the file that says which version/);
  assert.equal(at(), undefined);
});

test('the jobs of two projects write the record at the same time: no write fails, and both build one copy', async () => {
  const s = machine();
  const text = `const VT = require(${JSON.stringify(path.join(__dirname, 'lib', 'version-target.js'))}); const snap = { released: '0.99.2', products: [{ folders: [{ installed: '0.99.2' }] }] };
    let said = 0; for (let n = 0; n < 40; n++) said += VT.passed(${JSON.stringify(s.config)}, { snap, failed: false, at: new Date().toISOString() }).filter((l) => { if (/could/.test(l)) throw new Error(l); return true; }).length; console.log(said);`;
  const one = () => new Promise((ok) => { const p = require('child_process').spawn(process.execPath, ['-e', text], { env: s.env }); let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; }); p.on('close', () => ok(out.trim())); });
  const said = await Promise.all([one(), one(), one()]);
  assert.deepEqual(said.sort(), ['0', '0', '1']);
  assert.deepEqual(fs.readdirSync(path.dirname(s.file)).filter((f) => /good\.json./.test(f)), []);
});

test('everything is read and written on the machine a caller names, and nothing under the process\'s own home', () => {
  const s = machine();
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'other-'));
  const own = { HOME: process.env.HOME, XDG_STATE_HOME: process.env.XDG_STATE_HOME };
  const host = { env: s.env, home: s.base };
  process.env.HOME = other; delete process.env.XDG_STATE_HOME;
  try {
    require('./watchdog.js').main(['run', '--project', s.roots.acme], { cwd: s.base, env: s.env, home: s.base, procs: FP.noSession(), live: [], hostUnit: false, revive: () => [], upgradeDeps: { live: [], upgradeDeps: {} } });
    s.pass(quarter(0));
    s.open('bg-9', { commit: s.old, version: '0.99.1' });
    assert.equal(VT.setTarget(s.config, { commit: s.old, version: '0.99.1', reason: 'x', opening: 'bg-9', since: quarter(0) }, host), null);
    assert.equal(VT.readTarget(), null);
    assert.equal(TV.released(s.config, host).version, '0.99.1');
    const r = s.upgrade();
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(s.on(), s.all('0.99.1'));
    VT.endTarget(host);
    assert.ok(!fs.existsSync(s.file));
    assert.deepEqual(fs.readdirSync(other, { recursive: true }).filter((f) => !/^(?:\.beads|\.config(?:$|\/bd))/.test(f)), [], 'bd keeps its own files there');
  } finally { Object.assign(process.env, own); }
});

test('an unreadable target refuses no start half-way either: a folder on the target and one on the newer version both start', () => {
  const s = machine();
  put(path.join(s.config, 'fail.json'), [s.dirs['garden/product-manager']]);
  s.back(); s.upgrade();
  assert.match(TV.startProblem(s.roots.garden, s.dirs['garden/product-manager'], { config: s.config }), /while the version the owner went back to is 0\.99\.1/);
  put(s.file, '{');
  for (const id of ['chief-of-staff', 'product-manager']) assert.equal(TV.startProblem(s.roots.garden, s.dirs[`garden/${id}`], { config: s.config }), null);
  assert.equal(s.upgrade().code, 1);
});

test('a job file somebody changed is said in the upgrade\'s own output, and oldTexts names every file that does not know the target', () => {
  const s = machine();
  const L = require('./lib/launcher.js');
  assert.deepEqual(L.oldTexts(s.roots.acme), []);
  const job = path.join(s.roots.acme, '.delivery', 'watchdog', 'job.js');
  put(job, '#!/usr/bin/env node\nfunction mine() {}\n');
  assert.deepEqual(L.oldTexts(s.roots.acme), [job]);
  const r = s.upgrade();
  assert.match(r.out, /acme\/chief-of-staff: warning: the watchdog's job file is left as it is: /);
  put(path.join(s.roots.acme, '.delivery', 'bin', 'role-gate.js'), 'old');
  assert.equal(L.oldTexts(s.roots.acme).length, 2);
  // one written while no version could be gone back to knows of a target and ignores every one
  const launcher = path.join(s.roots.garden, L.LAUNCHER_REL);
  const gate = path.join(s.roots.garden, '.delivery', 'bin', 'role-gate.js');
  const files = [launcher, path.join(s.roots.garden, '.delivery', 'watchdog', 'job.js'), gate];
  assert.deepEqual(L.oldTexts(s.roots.garden), []);
  put(files[1], require('./watchdog.js').shimBody(s.roots.garden, PLUGIN, s.config));
  const texts = files.map((f) => fs.readFileSync(f, 'utf8'));
  assert.deepEqual(L.oldTexts(s.roots.garden), []);
  files.forEach((f, i) => { assert.match(texts[i], /const FLOOR = "0\.65\.72"/); put(f, texts[i].replace(/const FLOOR = "0\.65\.72"/, 'const FLOOR = null')); });
  assert.deepEqual(L.oldTexts(s.roots.garden), files);
});

test('a machine taken back: a resumed conversation, a restarted session, a wake and what is installed go by "different", not "lower"', () => {
  const s = machine();
  const HM = require('./lib/host-manager.js');
  const c = (v) => HM.confirmation({ live: [{ cwd: '/r', sessionId: 'a' }], entry: { plugin_version: v, session_id: 'a' }, roleDir: '/r', installed: '0.99.1' });
  assert.deepEqual([c('0.99.2').state, c('0.99.2').than, c('0.99.1').state], ['older', 'a newer', 'back']);
  const WD = require('./lib/watchdog.js');
  const wake = (v, held = true) => WD.wakeCommand({ instance: 'builder', role: 'builder', roleDir: s.base, session: 'a', pluginVersion: v }, 'x', [], 'auto', { installed: '0.99.1', held });
  assert.equal(wake('0.99.2').mode, 'fresh');
  assert.equal(wake('0.99.2', false).mode, 'resume', 'with no target a newer one goes on');
  // the watchdog's own wake: the version it counts from, and whether the machine is held
  const woken = () => { const all = []; const dir = s.dirs['acme/chief-of-staff'];
    const said = require('./watchdog.js').wake(s.roots.acme, { stalls: [{ target: 'chief-of-staff', kind: 'x', key: 'x', due: true, line: 'x', plain: 'x' }], sessions: [{ instance: 'chief-of-staff', role: 'chief-of-staff', roleDir: dir, session: 'a', pluginVersion: '99.0.0' }] }, { env: s.env, home: s.base, live: [], now: '2026-12-25T10:00:00Z', dryRun: false, versionProblem: () => null, spawn: (bin, args) => { all.push(args); return null; } });
    assert.equal(all.length, 1, JSON.stringify(said)); return all[0].includes('--resume') ? 'resume' : 'fresh'; };
  assert.equal(woken(), 'resume');
  assert.notEqual(wake('0.99.1').mode, 'fresh');
  put(path.join(s.config, 'fail.json'), [s.dirs['garden/product-manager']]);
  s.back(); s.upgrade();
  assert.equal(woken(), 'fresh');
  const of = () => require('./lib/product-view.js').installOf(s.roots.acme, { product_github: 'example/market' }, { readFile: (f) => fs.readFileSync(f, 'utf8'), configDir: s.config }).sha;
  assert.equal(of(), s.old);
});

test('with no floor no target is set or taken up; what worked is kept all the same', () => {
  const s = machine();
  const text = `const VT = require(${JSON.stringify(path.join(__dirname, 'lib', 'version-target.js'))}); const c = ${JSON.stringify(s.config)}; const t = { commit: ${JSON.stringify(s.old)}, version: '0.99.1' };
    const snap = { released: '0.99.2', products: [{ folders: [{ installed: '0.99.2' }] }] };
    console.log(JSON.stringify([VT.FLOOR, VT.problem(c, t), VT.setTarget(c, { ...t, reason: 'x', opening: 'bg-1', since: '' }), VT.passed(c, { snap, failed: false, at: '2026-12-25T10:00:00Z' }), VT.readTarget()]));`;
  const run = () => { const r = spawnSync(process.execPath, ['-e', text], { env: s.env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
  const none = 'no version of the plugin can be gone back to yet';
  const real = /^const FLOOR = null;$/m.test(fs.readFileSync(path.join(__dirname, 'lib', 'version-target.js'), 'utf8'));
  if (!real) return; // a floor is set: the next test holds it to its number
  assert.deepEqual(run(), [null, none, none, ['A copy of version 0.99.2 is kept: every folder is on it.'], null]);
  assert.ok(!fs.existsSync(s.file));
  // a file that an opening on record names is ignored too
  assert.equal(s.back(), null);
  assert.match(run()[4].ignored, /is ignored: no version of the plugin can be gone back to yet/);
});

test('the floor is null while nothing sets a target, and a number from the version on that does', () => {
  const floor = /^const FLOOR = (.*);$/m.exec(fs.readFileSync(path.join(PLUGIN, TARGET), 'utf8'))[1].replace(/'/g, '');
  const setting = fs.readdirSync(__dirname, { recursive: true }).filter((f) => /\.js$/.test(f) && !/\.test\.js$|^testing/.test(f) && f !== path.join('lib', 'version-target.js') && /\bsetTarget\b/.test(fs.readFileSync(path.join(__dirname, f), 'utf8')));
  if (!setting.length) { assert.equal(floor, 'null'); return; }
  const here = json(path.join(PLUGIN, '.claude-plugin', 'plugin.json')).version;
  assert.equal(TV.compareVersions(floor, '0.65.73'), 1, `${setting.join(', ')} sets a target, and the lowest version is ${floor}: set FLOOR to the version that ships it`);
  assert.notEqual(TV.compareVersions(floor, here), 1);
});

test('a pass leaves no mark when it ends, and one found is a pass that broke off', () => {
  const s = machine();
  const marks = path.join(path.dirname(s.file), 'passes');
  // a test run that names no home writes none, so none lands in the home of the person who runs the tests
  const r = spawnSync(process.execPath, [path.join(__dirname, 'watchdog.js'), 'run', '--project', s.roots.acme], { cwd: s.base, env: s.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(!fs.existsSync(marks));
  // the pass tells its upgrade part of it, once
  const told = [];
  const pass = () => require('./watchdog.js').main(['run', '--project', s.roots.acme], { cwd: s.base, env: s.env, home: s.base, procs: FP.noSession(), live: [], hostUnit: false, revive: () => [], autoUp: (root, o) => { told.push(o.broke); return []; } });
  VT.openPass(s.roots.acme);
  pass(); pass();
  assert.deepEqual(told, [true, false]);
  assert.deepEqual(fs.readdirSync(marks), []);
  const one = VT.openPass(s.roots.acme);
  assert.equal(one.broke, false);
  assert.equal(VT.openPass(s.roots.acme).broke, true);
  assert.equal(VT.openPass(s.roots.garden).broke, false, 'each project has its own');
});

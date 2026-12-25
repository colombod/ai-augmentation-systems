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
  const v = spawnSync(process.execPath, [path.join(__dirname, 'versions.js')], { cwd: s.base, env: s.env, encoding: 'utf8' });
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

test('a version every folder was level on for a full day of passes is kept, with a copy that needs no network; a failure or a pass that broke off starts the day again', () => {
  const s = machine();
  const good = () => { try { return json(path.join(path.dirname(s.file), 'good.json')); } catch (err) { return {}; } };
  const passes = (from, to, deps) => { let out = ''; for (let n = from; n <= to; n++) out = s.pass(quarter(n), deps); return out; };
  // four hours of passes, a night asleep, then on: the night does not count
  passes(0, 16);
  assert.equal(good().now.ran, 4 * 3600e3);
  s.pass(quarter(60));
  assert.equal(good().now.ran, 4 * 3600e3);
  // one folder is not level: the day starts again
  const f = path.join(s.config, 'plugins', 'installed_plugins.json');
  const level = fs.readFileSync(f, 'utf8');
  fs.writeFileSync(f, level.replace('"version":"0.99.2"', '"version":"0.99.1"'));
  put(path.join(s.config, 'fail.json'), Object.values(s.dirs));
  s.pass(quarter(61));
  assert.equal(good().now, null);
  fs.writeFileSync(f, level);
  put(path.join(s.config, 'fail.json'), []);
  // a pass that broke off, as the job tells it
  passes(62, 63);
  assert.ok(good().now.ran > 0);
  const watchdog = require('./watchdog.js');
  watchdog.autoUpgrade(s.roots.acme, { env: s.env, home: s.base, now: quarter(64), broke: true, deps: { upgradeDeps: {} } });
  assert.equal(good().now, null);
  // an upgrade that fails ends the count, though every folder is on the version
  passes(65, 68);
  assert.ok(good().now.ran > 0);
  const tj = path.join(s.roots.acme, '.delivery', 'team', 'team.json');
  put(tj, { ...json(tj), note: 'changed' });
  let failed = 0;
  for (let n = 69; n <= 73; n++) { if (/cannot prepare/.test(s.pass(quarter(n), { upgradeDeps: { identity: { kind: 'none' }, prepare: () => { throw new Error('cannot prepare'); }, runDeps: { exec: () => 'inactive', ps: () => '' }, bin: path.join(s.base, 'bin', 'claude') } }))) { failed++; assert.equal(good().now, null); } }
  assert.ok(failed);
  assert.deepEqual(s.on(), s.all('0.99.2'));
  const from = 74;
  passes(from, from + 1);
  const start = (Date.parse(good().now.since) - Date.parse(quarter(0))) / 900e3;
  passes(from + 2, start + 95);
  assert.equal(VT.lastGood(), null, 'not a full day yet');
  assert.match(s.pass(quarter(start + 96)), /Version 0\.99\.2 worked on every folder for a full day of passes/);
  const g = VT.lastGood();
  assert.deepEqual([g.version, g.commit, fs.existsSync(path.join(g.files, g.src, 'scripts', 'watchdog.js'))], ['0.99.2', s.now, true]);
  assert.equal(VT.lastGood('0.99.2'), null, 'not the one that runs');
  assert.doesNotMatch(s.pass(quarter(start + 97)), /worked on every folder/, 'said once');
  // it is gone back to with no network and with a marketplace copy that has lost the commit
  s.back(); s.upgrade();
  fs.rmSync(s.clone, { recursive: true });
  git(s.base, 'clone', '-q', '--depth', '1', '--revision', s.old, `file://${s.src}`, s.clone);
  fs.renameSync(s.src, `${s.src}.off`);
  try { assert.equal(s.back(s.now, '0.99.2', 'bg-2'), null); assert.equal(s.upgrade().code, 0); } finally { fs.renameSync(`${s.src}.off`, s.src); }
  assert.deepEqual(s.on(), s.all('0.99.2'));
  // a copy somebody changed is not offered
  fs.appendFileSync(path.join(g.files, g.src, 'README.md'), 'x');
  assert.equal(VT.lastGood(), null);
});

test('the two last versions that worked are kept; installed files that are not the commit\'s keep nothing', () => {
  const s = machine();
  const snap = (v) => ({ released: v, products: [{ folders: [{ installed: v }] }] });
  const day = (v, from) => { const out = []; for (let n = from; n <= from + 96; n++) out.push(...VT.passed(s.config, { snap: snap(v), failed: false, at: quarter(n) })); return out.join(); };
  const older = path.join(path.dirname(s.file), 'good', 'c'.repeat(40));
  put(path.join(older, 'x'), '');
  put(path.join(path.dirname(s.file), 'good.json'), { good: [{ version: '0.99.0', commit: 'c'.repeat(40), files: older }] });
  assert.match(day('0.99.2', 0), /worked on every folder/);
  assert.ok(fs.existsSync(older));
  s.back(); s.upgrade();
  const file = path.join(s.config, 'plugins', 'cache', 'ai-augmentation-systems', 'delivery', '0.99.1', 'README.md');
  fs.writeFileSync(file, 'altered');
  assert.match(day('0.99.1', 200), /no copy of it could be kept \(its installed files differ .*README\.md/);
  fs.writeFileSync(file, 'old');
  assert.match(day('0.99.1', 400), /worked on every folder/);
  assert.equal(VT.lastGood().version, '0.99.1');
  assert.equal(VT.lastGood('0.99.1').version, '0.99.2');
  // one folder on another version ends the count, though nothing failed
  const now = () => json(path.join(path.dirname(s.file), 'good.json')).now;
  assert.equal(now().version, '0.99.1');
  VT.passed(s.config, { snap: { released: '0.99.1', products: [{ folders: [{ installed: '0.99.1' }, { installed: '0.99.2' }] }] }, failed: false, at: quarter(497) });
  assert.equal(now(), null);
  const list = [s.old, s.now, 'c'.repeat(40)].map((commit) => ({ commit }));
  assert.equal(list.filter((x) => fs.existsSync(path.join(path.dirname(s.file), 'good', x.commit))).length, 2);
});

test('the job as a program: a pass leaves no mark when it ends, and one found is a pass that broke off', () => {
  const s = machine();
  const run = () => spawnSync(process.execPath, [path.join(__dirname, 'watchdog.js'), 'run', '--project', s.roots.acme], { cwd: s.base, env: s.env, encoding: 'utf8' });
  const marks = path.join(path.dirname(s.file), 'passes');
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(fs.readdirSync(marks), []);
  // the pass tells its upgrade part of it, once
  const told = [];
  const pass = () => require('./watchdog.js').main(['run', '--project', s.roots.acme], { cwd: s.base, env: s.env, home: s.base, procs: FP.noSession(), live: [], hostUnit: false, revive: () => [], autoUp: (root, o) => { told.push(o.broke); return []; } });
  VT.openPass(s.roots.acme);
  pass(); pass();
  assert.deepEqual(told, [true, false]);
  const one = VT.openPass(s.roots.acme);
  assert.equal(one.broke, false);
  assert.equal(VT.openPass(s.roots.acme).broke, true);
  assert.equal(VT.openPass(s.roots.garden).broke, false, 'each project has its own');
});

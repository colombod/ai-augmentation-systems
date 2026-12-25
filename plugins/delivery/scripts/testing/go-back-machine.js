// scripts/testing/go-back-machine.js — a made-up machine for the tests of the held version: a marketplace in git with the
// plugin's own scripts at three commits, two projects of two roles each, and a made-up `claude` on PATH that installs as
// Claude Code does. Required before lib/version-target.js: it sets the lowest version in that file's text.
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { appendEntry } = require('../lib/chain.js');
// the plugin as it is once a version can be gone back to: the lowest one is set in the text, here and in the marketplace
const withFloor = (text) => { assert.match(text, /^const FLOOR = .*;$/m); return text.replace(/^const FLOOR = .*;$/m, "const FLOOR = '0.65.72';"); };
const TARGET = path.join('scripts', 'lib', 'version-target.js');
const load = require.extensions['.js'];
require.extensions['.js'] = (m, file) => (file === path.join(__dirname, '..', '..', TARGET) ? m._compile(withFloor(fs.readFileSync(file, 'utf8')), file) : load(m, file));
const VT = require('../lib/version-target.js');
const TV = require('../lib/team-versions.js');
const FP = require('./fake-procs.js');

const PLUGIN = path.join(__dirname, '..', '..');
const GIT = { ...process.env, ...require('./seated-team.js').GIT_ENV, GIT_CONFIG_GLOBAL: '/dev/null' };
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
  const team = json(path.join(__dirname, 'manifest', 'team.json'));
  const roots = {};
  const dirs = {};
  for (const name of ['acme', 'garden']) {
    const root = roots[name] = path.join(base, name);
    put(path.join(root, '.delivery', 'team', 'team.json'), { ...team, project: name, prefix: name, roles: team.roles.filter((r) => ['chief-of-staff', 'product-manager'].includes(r.id)) });
    fs.copyFileSync(path.join(__dirname, 'manifest', 'hosts.json'), path.join(root, '.delivery', 'team', 'hosts.json'));
    git(root, 'init', '-q'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'team');
    for (const id of ['chief-of-staff', 'product-manager']) {
      dirs[`${name}/${id}`] = path.join(base, `${name}-team`, id);
      put(path.join(dirs[`${name}/${id}`], '.delivery-role.json'), { instance: id, role: id, project_root: root });
    }
  }
  const HM = require('../lib/host-manager.js');
  put(HM.hostFile(env, base), { teams: Object.values(roots) });
  const s = { ...m, base, config, clone, env, roots, dirs };
  s.upgrade = () => require('../upgrade-teams.js').main([], { env, cwd: base, home: base, procs: FP.noSession(), config, runDeps: { exec: () => 'inactive', ps: () => '' }, bin: path.join(base, 'bin', 'claude') });
  s.on = () => Object.fromEntries(Object.entries(dirs).map(([k, d]) => [k, (TV.folderInstall(TV.installs(config).entries || [], d) || {}).version]));
  s.all = (v) => Object.fromEntries(Object.keys(dirs).map((k) => [k, v]));
  s.calls = () => { try { return fs.readFileSync(path.join(config, 'calls'), 'utf8').trim().split('\n'); } catch (err) { return []; } };
  s.file = path.join(env.XDG_STATE_HOME, 'delivery', 'host-manager', 'target.json');
  s.ledger = path.join(env.XDG_STATE_HOME, 'delivery', 'break-glass', 'ledger.ndjson');
  s.open = (id, target) => appendEntry(s.ledger, { type: 'open', id, at: '2026-12-25T10:00:00Z', action: 'go-back', target, words_key: id });
  // what break glass does: the opening, then the target
  s.back = (commit = m.old, version = '0.99.1', id = 'bg-1') => { s.open(id, { commit, version }); return VT.setTarget(config, { commit, version, reason: 'the newest one is wrong', opening: id, since: '2026-12-25T10:00:00Z' }); };
  s.pass = (at, deps = {}) => require('../watchdog.js').autoUpgrade(roots.acme, { env, home: base, now: at, deps: { upgradeDeps: { identity: { kind: 'none' }, runDeps: { exec: () => 'inactive', ps: () => '' }, bin: path.join(base, 'bin', 'claude') }, ...deps } }).join('\n');
  const r = s.upgrade();
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(s.on(), s.all('0.99.2'));
  fs.rmSync(path.join(config, 'calls'));
  return s;
}

module.exports = { machine, market, withFloor, git, put, json, PLUGIN, TARGET, GIT };

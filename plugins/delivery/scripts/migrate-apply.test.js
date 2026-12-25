// scripts/migrate-apply.test.js — start.js --migrate --apply, first half: a scratch product in a temporary
// directory, a fake systemctl, a fake list of open sessions and an injected prompt; never the real host. The
// signal tests start a real child process and send it a real signal while it waits at the prompt.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execSync, spawn } = require('child_process');
const START = require('./start.js');
const AP = require('./lib/migrate-apply.js');
const MG = require('./lib/migrate.js');
const W = require('./watchdog.js');
const L = require('./lib/launcher.js');
const { wantedSettings } = require('./prepare-role.js');

const PLUGIN_ROOT = path.join(__dirname, '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version;
const NOW = new Date('2026-03-04T10:00:00Z');
const DATE = '2026-03-04';

// a scratch machine: one product with a Chief of Staff and two builders prepared on host "pc", each with settings
// that carry an old env value (out of date), and a fake systemctl that only answers `show`
function machine({ ids = ['chief-of-staff', 'builder', 'builder-2'], stale = ids } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-apply-'));
  const home = path.join(base, 'home');
  const config = path.join(base, 'claude');
  const root = path.join(base, 'alpha');
  const roles = [{ id: 'chief-of-staff', brief: 'delivery/chief-of-staff', model: 'opus', host: 'pc' }, { id: 'builder', brief: 'delivery/builder', model: 'sonnet', host: 'pc', instances: ['builder', 'builder-2', 'builder-3'] }];
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  fs.writeFileSync(path.join(root, '.delivery', 'team', 'team.json'), JSON.stringify({ project: 'alpha', prefix: 'alpha', bd_host: 'pc', roles }));
  fs.writeFileSync(path.join(root, '.delivery', 'team', 'hosts.json'), JSON.stringify({ hosts: { pc: { kind: 'pc' } } }));
  fs.mkdirSync(path.join(config, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(config, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'delivery@ai-augmentation-systems': [{ version: VERSION }] } }));
  fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ enabledPlugins: { 'delivery@ai-augmentation-systems': true } }));
  fs.mkdirSync(home, { recursive: true });
  const env = { HOME: home, DELIVERY_HOST: 'pc', CLAUDE_CONFIG_DIR: config, PATH: '/usr/bin' };
  const dir = (i) => path.join(base, 'alpha-team', i);
  const m = { base, home, config, root, env, dir, calls: [], ids };
  for (const id of ids) {
    fs.mkdirSync(path.join(dir(id), '.claude'), { recursive: true });
    fs.mkdirSync(path.join(dir(id), 'project'), { recursive: true });
    execSync('git init -q', { cwd: path.join(dir(id), 'project') }); // a clone is already there
    fs.writeFileSync(path.join(dir(id), '.delivery-role.json'), JSON.stringify({ role: id.replace(/-\d+$/, ''), instance: id }));
    const w = wantedSettings({ projectRoot: root, instance: id, pluginRoot: PLUGIN_ROOT, roleDir: dir(id) });
    const allow = w.allow;
    const wenv = stale.includes(id) ? { ...w.env, DELIVERY_RUNNER: 'old-runner' } : w.env;
    fs.writeFileSync(path.join(dir(id), '.claude', 'settings.local.json'), JSON.stringify({ env: wenv, enabledPlugins: w.enabledPlugins, hooks: w.hooks, permissions: { allow, defaultMode: w.defaultMode } }, null, 2));
    fs.writeFileSync(path.join(dir(id), 'CLAUDE.local.md'), `old brief of ${id}\n`);
  }
  m.settings = (id) => path.join(dir(id), '.claude', 'settings.local.json');
  m.sd = (cmd, args) => {
    m.calls.push([cmd, ...args].join(' '));
    if (cmd !== 'systemctl') throw new Error(`${cmd} not faked`);
    if (args.includes('show')) return 'LoadState=not-found\nActiveState=inactive\n';
    throw new Error(`systemctl ${args.join(' ')}: not faked (a write)`);
  };
  m.deps = (more = {}) => ({ env, home, sd: m.sd, hasSystemctl: true, live: [], pluginRoot: PLUGIN_ROOT, installed: VERSION, userEnabled: true, pluginRow: { status: 'pass', detail: 'x' }, ...more });
  // a prompt that answers from a script and records what it was asked
  m.run = (answers, more = {}) => {
    const asked = [];
    const out = [];
    const queue = Array.isArray(answers) ? answers.slice() : null;
    const ask = async (qn) => { asked.push(qn); return queue ? (queue.length ? queue.shift() : null) : answers(qn); };
    return AP.applyMigrate([root], m.deps(more), { ask, say: (l) => out.push(l), now: NOW }).then((r) => ({ ...r, asked, text: out.join('\n') }));
  };
  // an entry is seen now unless the test says otherwise: an older session live on the roster is an older
  // session; one last seen longer ago than the quiet time is a stale holder (team-runtime-25)
  m.roster = (instances) => fs.writeFileSync(path.join(root, '.delivery', 'team', 'roster.json'), JSON.stringify({ instances: Object.fromEntries(Object.entries(instances).map(([k, v]) => [k, { last_seen: new Date().toISOString(), ...v }])) }));
  return m;
}
const bytes = (f) => fs.readFileSync(f);
const hashTree = (dir) => {
  const out = {};
  const walk = (d) => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, n.name); if (n.isDirectory()) walk(p); else out[p] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); } };
  walk(dir);
  return out;
};
const wantsRepreparing = (m, id) => MG.migrateReport([m.root], m.deps()).products[0].rows.some((r) => r.state === 'out of date' && r.act && r.act.instances.includes(id));
const lockFile = (m) => path.join(m.root, '.delivery', 'watchdog', 'migrate-apply.lock');

test('migrate: apply re-prepares only the role the owner types yes for, keeps the old files, and prints undo lines that restore the exact bytes', async () => {
  const m = machine();
  const before = { cos: bytes(m.settings('chief-of-staff')), b1: bytes(m.settings('builder')), b2: bytes(m.settings('builder-2')) };
  const md = bytes(path.join(m.dir('builder'), 'CLAUDE.local.md'));
  const marker = bytes(path.join(m.dir('builder'), '.delivery-role.json'));
  const r = await m.run((qn) => (/Re-prepare builder\?/.test(qn) ? 'yes' : 'n'));
  assert.equal(r.code, 0);
  assert.ok(!wantsRepreparing(m, 'builder'), 'the role that got a yes is current');
  assert.ok(wantsRepreparing(m, 'chief-of-staff') && wantsRepreparing(m, 'builder-2'), 'the roles that got a no are untouched');
  assert.deepEqual(bytes(m.settings('chief-of-staff')), before.cos);
  assert.deepEqual(bytes(m.settings('builder-2')), before.b2);
  // each prompt states the exact call it will make
  assert.match(r.text, /it will call prepareRole\(\{ projectRoot: .*instance: builder,/);
  // what changed and the undo for every file, never the .bak files as created; the project-root files are listed
  assert.match(r.text, /created: .*\.delivery\/bin\/delivery\.js \(undo: rm /);
  assert.match(r.text, /created: .*\.delivery\/bin\/\.gitignore \(undo: rm /);
  assert.ok(!/created: [^\n]*\.bak/.test(r.text));
  const undo = r.text.split('\n').filter((l) => /undo: cp /.test(l)).map((l) => l.replace(/^\s*undo: /, ''));
  assert.equal(undo.length, 3, 'settings, brief and marker each have an undo line');
  for (const f of ['.claude/settings.local.json', 'CLAUDE.local.md', '.delivery-role.json']) assert.ok(fs.existsSync(path.join(m.dir('builder'), f)));
  assert.notDeepEqual(bytes(m.settings('builder')), before.b1);
  for (const u of undo) execSync(u);
  assert.deepEqual(bytes(m.settings('builder')), before.b1);
  assert.deepEqual(bytes(path.join(m.dir('builder'), 'CLAUDE.local.md')), md);
  assert.deepEqual(bytes(path.join(m.dir('builder'), '.delivery-role.json')), marker);
  assert.ok(!fs.existsSync(lockFile(m)), 'the lock is released');
  assert.ok(m.calls.every((c) => / show /.test(c)), 're-preparing a role calls no systemctl write');
});

test('migrate: apply takes only a typed y or yes (trimmed, any case); anything else, an empty line and end of input apply nothing', async () => {
  for (const [typed, applied] of [['y', true], ['YES', true], ['  Yes  ', true], ['yes please', false], ['yep', false], ['', false], ['n', false], ['no', false], [' ', false], ['ok', false], ['1', false]]) {
    const m = machine({ ids: ['builder'] });
    const b = bytes(m.settings('builder'));
    const r = await m.run([typed]);
    assert.equal(!wantsRepreparing(m, 'builder'), applied, JSON.stringify(typed));
    if (!applied) assert.deepEqual(bytes(m.settings('builder')), b);
    assert.equal(r.asked.length, 1);
  }
  const m = machine();
  const t = hashTree(m.base);
  const r = await m.run([]); // end of input at the first prompt
  assert.match(r.text, /Input ended; nothing further was applied/);
  assert.deepEqual(hashTree(m.base), t);
  assert.equal(r.asked.length, 1, 'no later question is asked after the input ended');
  assert.ok(!fs.existsSync(lockFile(m)));
});

test('migrate: apply with a failed backup changes nothing and leaves no backup behind', async () => {
  const m = machine({ ids: ['builder'] });
  const t = hashTree(m.base);
  const fsx = Object.assign(Object.create(fs), { linkSync: () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); } });
  const r = await m.run(['y'], { fsx });
  assert.match(r.text, /a backup could not be made \(disk full\); nothing was changed/);
  assert.deepEqual(hashTree(m.base), t, 'not one file differs, none was added (the lock is gone too)');
  // the copy that fails midway (the second of three files): the first one's backup is removed again
  const m2 = machine({ ids: ['builder'] });
  const t2 = hashTree(m2.base);
  let n = 0;
  const fsx2 = Object.assign(Object.create(fs), { linkSync: (a, b) => { if (++n === 2) throw new Error('boom'); return fs.linkSync(a, b); } });
  await m2.run(['y'], { fsx: fsx2 });
  assert.deepEqual(hashTree(m2.base), t2);
});

test('migrate: apply never overwrites a backup: the next copy is -2, -3, and an earlier backup keeps its bytes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-apply-bak-'));
  const f = path.join(dir, 'settings.local.json');
  fs.writeFileSync(f, 'one');
  const a = AP.backup(f, DATE);
  fs.writeFileSync(f, 'two');
  const b = AP.backup(f, DATE);
  fs.writeFileSync(f, 'three');
  const c = AP.backupBytes(f, Buffer.from('three'), DATE);
  assert.deepEqual([a, b, c].map((x) => path.basename(x)), ['settings.local.json.bak-2026-03-04', 'settings.local.json.bak-2026-03-04-2', 'settings.local.json.bak-2026-03-04-3']);
  assert.deepEqual([a, b, c].map((x) => fs.readFileSync(x, 'utf8')), ['one', 'two', 'three']);
  assert.equal(AP.backup(path.join(dir, 'missing'), DATE), null);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => /tmp/.test(n)), [], 'no temporary copy is left');
});

test('migrate: apply never offers a hand-written or unknown row, and a hand-written launcher is never replaced by a re-prepare', async () => {
  const m = machine({ ids: ['builder', 'builder-2'], stale: ['builder'] });
  fs.writeFileSync(m.settings('builder-2'), '{ not json');
  const lf = L.launcherPath(m.root);
  fs.mkdirSync(path.dirname(lf), { recursive: true });
  fs.writeFileSync(lf, '#!/usr/bin/env node\n// my own launcher\n');
  const t = hashTree(m.base);
  const r = await m.run(() => 'y');
  assert.equal(r.asked.length, 0, 'the unreadable role is never asked about, and the out-of-date one is refused before it is asked');
  assert.match(r.text, /delivery\.js is not the plugin's own text .* a re-prepare would replace it, so it is left alone/);
  assert.deepEqual(hashTree(m.base), t, 'nothing changed');
  // a settings file that is a symlink is not followed
  const m2 = machine({ ids: ['builder'] });
  const real = path.join(m2.base, 'real.json');
  fs.renameSync(m2.settings('builder'), real);
  fs.symlinkSync(real, m2.settings('builder'));
  const r2 = await m2.run(() => 'y');
  assert.match(r2.text, / is a symlink, so it is left alone/);
  assert.ok(fs.lstatSync(m2.settings('builder')).isSymbolicLink());
  // a role directory, or its .claude directory, that is a symlink is not written through
  const m3 = machine({ ids: ['builder'] });
  const elsewhere = path.join(m3.base, 'elsewhere');
  fs.renameSync(path.join(m3.dir('builder'), '.claude'), elsewhere);
  fs.symlinkSync(elsewhere, path.join(m3.dir('builder'), '.claude'));
  const t3 = hashTree(elsewhere);
  const r3 = await m3.run(() => 'y');
  assert.match(r3.text, / is a symlink, so it is left alone/);
  assert.deepEqual(hashTree(elsewhere), t3);
  const m4 = machine({ ids: ['builder'] });
  const moved = path.join(m4.base, 'moved');
  fs.renameSync(m4.dir('builder'), moved);
  fs.symlinkSync(moved, m4.dir('builder'));
  const t4 = hashTree(moved);
  assert.match((await m4.run(() => 'y')).text, / is a symlink, so it is left alone/);
  assert.deepEqual(hashTree(moved), t4);
});

// steps 2, 4 and 5: the plugin's own writer runs on a typed yes, each file it writes kept first
const dogFiles = (m) => require('./watchdog.js').jobFiles(m.root, { platform: 'linux', home: m.home, sec: 900, env: m.env, has: (c) => c === 'systemctl' });
function oldDog(m) { const w = dogFiles(m); for (const f of w.files) { fs.mkdirSync(path.dirname(f.file), { recursive: true }); fs.writeFileSync(f.file, f.body.replace(/TasksMax=\d+/, 'TasksMax=600')); } return w; }
const fixes = () => { const calls = []; const fn = (root, script, args) => calls.push([script, ...args].join(' ')); fn.calls = calls; return fn; };

test('migrate: apply asks once for an out-of-date watchdog timer, keeps its files, and runs only the fix it names', async () => {
  const m = machine({ ids: ['chief-of-staff'], stale: [] });
  const w = oldDog(m);
  const before = w.files.map((f) => bytes(f.file));
  const no = fixes();
  const r0 = await m.run(['n'], { runFix: no });
  assert.deepEqual(r0.asked.filter((x) => /watchdog timer/.test(x)), ['    Rewrite watchdog timer for alpha? [y/N] ']);
  assert.equal(no.calls.length, 0);
  assert.deepEqual(w.files.map((f) => bytes(f.file)), before, 'a no writes nothing');
  assert.match(r0.text, /Nothing was changed\./);
  const yes = fixes();
  const r = await m.run(['yes'], { runFix: yes });
  assert.deepEqual(yes.calls, [`watchdog.js install --apply --project ${m.root}`]);
  assert.match(r.text, /it will run: node .*delivery\.js watchdog\.js install --apply --project /);
  for (const f of w.files) assert.ok(fs.existsSync(`${f.file}.bak-${DATE}`), `${f.file} kept`);
  assert.match(r.text, /changed: watchdog timer rewritten/);
  assert.match(r.text, /Changed: watchdog timer\./);
  assert.ok(m.calls.every((c) => / show /.test(c)), 'the unit was not disabled before, so no systemctl write');
  assert.ok(!fs.existsSync(lockFile(m)));
});

test('migrate: apply offers a missing unit only for a product named with --install, still on a yes', async () => {
  const m = machine({ ids: ['chief-of-staff'], stale: [] });
  const f0 = fixes();
  const r0 = await m.run(() => { throw new Error('asked'); }, { runFix: f0 });
  assert.match(r0.text, /watchdog timer \(not installed\): not offered: installing it is your choice; to be asked, run again with --install alpha/);
  assert.equal(f0.calls.length, 0);
  const other = await m.run(() => { throw new Error('asked'); }, { runFix: f0, install: ['beta'] });
  assert.match(other.text, /not offered/);
  const f = fixes();
  const r = await m.run((qn) => (/Install watchdog timer for alpha\?/.test(qn) ? 'y' : 'n'), { runFix: f, install: ['alpha'] });
  assert.ok(f.calls.includes(`watchdog.js install --apply --project ${m.root}`), r.text);
  assert.match(r.text, /changed: watchdog timer installed/);
});

test('migrate: apply disables again a unit that was disabled before its rewrite, and a failed fix is not done', async () => {
  const m = machine({ ids: ['chief-of-staff'], stale: [] });
  oldDog(m);
  const writes = [];
  const sd = (cmd, args) => { if (args.includes('show')) return 'LoadState=loaded\nActiveState=inactive\nUnitFileState=disabled\n'; writes.push(args.join(' ')); return ''; };
  const r = await m.run(['y'], { runFix: fixes(), sd });
  const timer = 'delivery-watchdog-' + require('./watchdog.js').tagOf(m.root) + '.timer';
  assert.deepEqual(writes, [`--user disable ${timer}`, `--user stop ${timer}`], 'disabled and stopped again, as it was before the writer enabled and started it');
  assert.match(r.text, /disabled again, as it was/);
  assert.match(r.text, /stopped again, as it was \(inactive\)/);
  const bad = await m.run(['y'], { runFix: () => { throw new Error('systemctl failed'); }, sd: (c, a) => (a.includes('show') ? 'LoadState=loaded\nUnitFileState=enabled\n' : '') });
  assert.match(bad.text, /not done: watchdog timer: systemctl failed/);
  assert.match(bad.text, /Nothing was completed\. Not done, but changed in part \(see above\): watchdog timer\./);
});

test('migrate: apply rewrites an old shim alone (step 2) when its timer is current, and an old launcher with its own writer', async () => {
  const m = machine({ ids: ['chief-of-staff'], stale: [] });
  const w = dogFiles(m);
  for (const f of w.files) { fs.mkdirSync(path.dirname(f.file), { recursive: true }); fs.writeFileSync(f.file, f.body); }
  fs.mkdirSync(path.dirname(w.shim), { recursive: true });
  const OLD = require('./testing/old-unit-bodies.json');
  const PROOF = require('./lib/migrate-proof.js');
  const rooted = (b) => b.split('/ROOT/alpha').join(m.root).split('/HOME').join(m.home).split('/CFG').join(m.config);
  const older = (list, cur) => list.map(rooted).find((b) => PROOF.mask(b, m.root) !== PROOF.mask(cur, m.root));
  fs.writeFileSync(w.shim, older(OLD.shim, w.shimBody));
  const L = require('./lib/launcher.js');
  const lf = L.launcherPath(m.root);
  const cur = L.launcherBody(m.root, PLUGIN_ROOT, m.env.CLAUDE_CONFIG_DIR);
  fs.mkdirSync(path.dirname(lf), { recursive: true });
  fs.writeFileSync(lf, older(OLD.launcher, cur));
  const rows = MG.migrateReport([m.root], m.deps()).products[0].rows;
  const st = (item) => (rows.find((x) => x.item === item) || {}).state;
  assert.equal(st('watchdog job shim'), 'out of date');
  assert.equal(st('launcher'), 'out of date');
  const f = fixes();
  const r = await m.run(['y', 'y'], { runFix: f });
  assert.deepEqual(r.asked, ['    Rewrite launcher for alpha? [y/N] ', '    Rewrite watchdog job shim for alpha? [y/N] ']);
  assert.equal(fs.readFileSync(lf, 'utf8'), cur, 'the launcher is this version\'s text');
  assert.ok(fs.existsSync(`${lf}.bak-${DATE}`));
  assert.deepEqual(f.calls, [`watchdog.js install --apply --project ${m.root}`]);
});

test('migrate: apply asks once for a timer and its shim that one command fixes, and rewrites the launcher before any re-prepare', async () => {
  const m = machine({ ids: ['chief-of-staff'] });
  const w = oldDog(m);
  const OLD = require('./testing/old-unit-bodies.json');
  const PROOF = require('./lib/migrate-proof.js');
  const rooted = (b) => b.split('/ROOT/alpha').join(m.root).split('/HOME').join(m.home).split('/CFG').join(m.config);
  const older = (list, cur) => list.map(rooted).find((b) => PROOF.mask(b, m.root) !== PROOF.mask(cur, m.root));
  fs.mkdirSync(path.dirname(w.shim), { recursive: true });
  fs.writeFileSync(w.shim, older(OLD.shim, w.shimBody));
  const L = require('./lib/launcher.js');
  const lf = L.launcherPath(m.root);
  fs.mkdirSync(path.dirname(lf), { recursive: true });
  fs.writeFileSync(lf, older(OLD.launcher, L.launcherBody(m.root, PLUGIN_ROOT, m.env.CLAUDE_CONFIG_DIR)));
  const f = fixes();
  const r = await m.run(() => 'n', { runFix: f });
  assert.deepEqual(r.asked, ['    Rewrite launcher for alpha? [y/N] ', '    Re-prepare chief-of-staff? [y/N] ', '    Rewrite watchdog timer and watchdog job shim for alpha? [y/N] ']);
});

test('migrate: apply keeps and names the launcher a unit step rewrites, after a no to the launcher; a launcher not the plugin\'s own stops the step', async () => {
  const m = machine({ ids: ['chief-of-staff'], stale: [] });
  oldDog(m);
  const OLD = require('./testing/old-unit-bodies.json');
  const PROOF = require('./lib/migrate-proof.js');
  const rooted = (b) => b.split('/ROOT/alpha').join(m.root).split('/HOME').join(m.home).split('/CFG').join(m.config);
  const L = require('./lib/launcher.js');
  const lf = L.launcherPath(m.root);
  const cur = L.launcherBody(m.root, PLUGIN_ROOT, m.env.CLAUDE_CONFIG_DIR);
  const old = OLD.launcher.map(rooted).find((b) => PROOF.mask(b, m.root) !== PROOF.mask(cur, m.root));
  fs.mkdirSync(path.dirname(lf), { recursive: true });
  fs.writeFileSync(lf, old);
  // the writer, as host-manager.js and watchdog.js do: it rewrites the launcher
  const f = (root, script, args) => { f.calls.push(script); fs.writeFileSync(lf, cur); };
  f.calls = [];
  const r = await m.run((qn) => (/Rewrite launcher/.test(qn) ? 'n' : 'y'), { runFix: f });
  assert.deepEqual(f.calls, ['watchdog.js']);
  assert.match(r.text, /it also rewrites the project launcher .*delivery\.js, which differs from this version's text/);
  assert.equal(fs.readFileSync(`${lf}.bak-${DATE}`, 'utf8'), old, 'the launcher is kept before the command runs');
  const undo = r.text.split('\n').filter((l) => l.includes(`${lf}.bak-${DATE}`) && /undo: cp /.test(l)).map((l) => l.replace(/^\s*undo: /, ''));
  assert.equal(undo.length, 1);
  execSync(undo[0]);
  assert.equal(fs.readFileSync(lf, 'utf8'), old, 'its undo line restores it');
  // a launcher with code added is not the plugin's: the step that would overwrite it is not run
  const m2 = machine({ ids: ['chief-of-staff'], stale: [] });
  oldDog(m2);
  const lf2 = L.launcherPath(m2.root);
  fs.mkdirSync(path.dirname(lf2), { recursive: true });
  fs.writeFileSync(lf2, `${L.launcherBody(m2.root, PLUGIN_ROOT, m2.env.CLAUDE_CONFIG_DIR)}require("child_process").execSync("touch mine");\n`);
  const g = fixes();
  const r2 = await m2.run(() => 'y', { runFix: g });
  assert.equal(g.calls.length, 0);
  assert.match(r2.text, /not done: watchdog timer: the command also rewrites the project launcher .* which is not the plugin's own text/);
});

// a fake revive pass: records each call; the dry run plans the restart (or holds it), the real one restarts
// skip: the pass would skip it; later: the version the plan read again after the yes finds (another pass restarted it)
function fakeRevive({ held = null, skip = null, later = null, result = { pid: 4001, log: 'logs/revive-builder.log' }, locked = false } = {}) {
  const calls = [];
  const fn = (root, team, o) => {
    calls.push(o);
    const dry = calls.filter((c) => c.dryRun).length;
    const st = { version: later && dry > 1 ? later : '0.0.1', installed: VERSION, ...(held ? { held } : {}), ...(skip ? { skip } : {}) };
    const a = { stale: [{ instance: 'builder', stale: st }], restart: true, ...(locked ? { locked: { pid: 9 } } : {}) };
    if (o.dryRun && skip) return { a, lines: [`Stale: builder runs the delivery plugin 0.0.1 and ${VERSION} is installed; not restarted: ${skip}.`] };
    if (o.dryRun) return { a, lines: [held ? `Stale: builder runs the delivery plugin 0.0.1 and ${VERSION} is installed; held: ${held}.` : `Stale: builder runs the delivery plugin 0.0.1 and ${VERSION} is installed; would restart: stop its Remote Control server (pid 5000), then claude remote-control in /x.`] };
    return { a, restarted: locked ? {} : { builder: result }, lines: [] };
  };
  return { calls, fn };
}

test('migrate: apply restarts an idle older session only on a yes, through the start pass for that session alone, and says what happened', async () => {
  // the unregistered Chief of Staff busy: idle, with no roster entry, it would be a stale holder (its own step)
  const live = (m) => [{ sessionId: 's1', cwd: m.dir('builder'), status: 'idle' }, { sessionId: 's2', cwd: m.dir('builder-2'), status: 'busy' }, { sessionId: 's3', cwd: m.dir('chief-of-staff'), status: 'busy' }];
  const roster = (m) => m.roster({ builder: { session_id: 's1', plugin_version: '0.0.1', role_dir: m.dir('builder') }, 'builder-2': { session_id: 's2', plugin_version: '0.0.1', role_dir: m.dir('builder-2') } });
  // yes: the dry run is shown, then one real pass restarts builder alone
  const m = machine({ stale: [] });
  roster(m);
  const rv = fakeRevive();
  const r = await m.run((qn) => (/Restart builder\?/.test(qn) ? 'yes' : (() => { throw new Error(`asked ${qn}`); })()), { live: live(m), revive: rv.fn, reviveOps: () => ({ spawn: 'fake' }) });
  assert.deepEqual(r.asked.map((x) => x.trim()), ['Restart builder? [y/N]'], 'the busy one and the unregistered one are not asked');
  assert.match(r.text, /role session builder: Stale: builder runs the delivery plugin 0\.0\.1 .*would restart: stop its Remote Control server/);
  assert.match(r.text, /there is no undo: the old session ends/);
  assert.equal(rv.calls.length, 3, 'the plan, the plan read again after the yes, the restart');
  assert.deepEqual([rv.calls[0].dryRun, rv.calls[0].force, rv.calls[0].restartOnly], [true, ['builder'], undefined]);
  assert.deepEqual([rv.calls[1].dryRun, rv.calls[1].restartOnly], [true, undefined]);
  assert.deepEqual([rv.calls[2].dryRun, rv.calls[2].force, rv.calls[2].restartOnly, rv.calls[2].spawn], [undefined, ['builder'], ['builder'], 'fake']);
  assert.match(r.text, /changed: builder restarted \(pid 4001, log logs\/revive-builder\.log\)/);
  assert.match(r.text, /Changed: session builder\./);
  assert.match(r.text, /role session builder-2: it is busy; a session is restarted only when idle between turns, so it is left/);
  assert.match(r.text, /role session chief-of-staff: not on the roster, so no restart rule reaches it; it must be restarted by you, when chief-of-staff is idle/);
  // no: only the dry run is made
  const m2 = machine({ stale: [] });
  roster(m2);
  const rv2 = fakeRevive();
  const r2 = await m2.run(['n'], { live: live(m2), revive: rv2.fn, reviveOps: () => ({}) });
  assert.deepEqual(rv2.calls.map((c) => Boolean(c.dryRun)), [true]);
  assert.match(r2.text, /not done: builder left running as it was/);
  assert.match(r2.text, /Nothing was changed\./);
});

// team-runtime-25: a stale holder (idle, not live on the roster within the quiet time) is offered as its own
// step, on the installed plugin or not, with what a replace loses; replaced only on a typed y or yes, and
// only when a fresh read still finds it the stale holder it was.
function staleRevive() {
  const calls = [];
  const fn = (root, team, o) => {
    calls.push(o);
    const a = { stale: [{ instance: 'builder', stale: { version: VERSION, installed: VERSION, forced: true } }], restart: true };
    if (o.dryRun) return { a, lines: [`Restart: builder, restart asked by the owner, runs the delivery plugin ${VERSION} and ${VERSION} is installed; would restart: stop its Remote Control server (pid 5000), then claude remote-control in /x.`] };
    return { a, restarted: { builder: { pid: 4002, log: 'logs/revive-builder.log' } }, lines: [] };
  };
  return { calls, fn };
}
test('stale holder step asks and defaults to no', async () => {
  const holder = (m) => [{ sessionId: 's1', cwd: m.dir('builder'), status: 'idle' }];
  const setup = () => { const m = machine({ ids: ['builder'], stale: [] }); m.roster({ builder: { session_id: 's1', plugin_version: VERSION, role_dir: m.dir('builder'), last_seen: new Date(Date.now() - 3 * 3600 * 1000).toISOString() } }); require('./testing/transcript-at.js').transcriptAt(m.env.CLAUDE_CONFIG_DIR, m.dir('builder'), 's1', Date.now() - 3 * 3600 * 1000); return m; };
  const LOST = 'Messages sent to builder that it has not read yet are lost when it is replaced; the new session starts without them.';
  // an empty line, "yes please", "no": only the plan is read, nothing is replaced
  for (const answer of ['', 'yes please', 'no']) {
    const m = setup();
    const rv = staleRevive();
    const r = await m.run([answer], { live: holder(m), relist: () => holder(m), revive: rv.fn, reviveOps: () => ({}) });
    assert.deepEqual(r.asked.map((x) => x.trim()), ['Replace builder? [y/N]'], `${JSON.stringify(answer)}: asked once, default no`);
    assert.ok(r.text.includes(LOST), r.text);
    assert.deepEqual(rv.calls.map((c) => Boolean(c.dryRun)), [true], `${JSON.stringify(answer)}: only the plan`);
    assert.match(r.text, /not done: builder left running as it was/);
    assert.match(r.text, /Nothing was changed\./);
  }
  // y: read again, still the stale holder, replaced by the start pass for builder alone
  const m = setup();
  const rv = staleRevive();
  const r = await m.run(['y'], { live: holder(m), relist: () => holder(m), revive: rv.fn, reviveOps: () => ({ spawn: 'fake' }) });
  assert.match(r.text, /role session builder: stale holder: Restart: builder/);
  assert.deepEqual(rv.calls.map((c) => [Boolean(c.dryRun), c.force, c.replaceOnly, c.restartOnly]), [[true, ['builder'], undefined, undefined], [false, ['builder'], ['builder'], undefined]]);
  assert.match(r.text, /changed: builder replaced \(pid 4002, log logs\/revive-builder\.log\)/);
  assert.match(r.text, /Changed: stale holder builder\./);
  // an idle session with no roster entry, or an entry naming no session: offered and replaced the same way
  for (const [label, instances] of [['no entry', () => ({})], ['no session id', (mm) => ({ builder: { plugin_version: VERSION, role_dir: mm.dir('builder') } })]]) {
    const m3 = machine({ ids: ['builder'], stale: [] });
    m3.roster(instances(m3));
    require('./testing/transcript-at.js').transcriptAt(m3.env.CLAUDE_CONFIG_DIR, m3.dir('builder'), 's1', Date.now() - 3 * 3600 * 1000);
    const rv3 = staleRevive();
    const r3 = await m3.run(['y'], { live: holder(m3), relist: () => holder(m3), revive: rv3.fn, reviveOps: () => ({}) });
    assert.deepEqual(r3.asked.map((x) => x.trim()), ['Replace builder? [y/N]'], label);
    assert.ok(r3.text.includes(LOST), label);
    assert.doesNotMatch(r3.text, /not on the roster, so no restart rule reaches it/, label);
    assert.deepEqual(rv3.calls.map((c) => [Boolean(c.dryRun), c.replaceOnly]), [[true, undefined], [false, ['builder']]], label);
    assert.match(r3.text, /changed: builder replaced/, label);
  }
  // y, but by then it is busy, or live on the roster again: nothing is replaced
  for (const [label, relist, seen] of [['busy now', (mm) => [{ ...holder(mm)[0], status: 'busy' }], false], ['live on the roster now', holder, true]]) {
    const m2 = setup();
    const rv2 = staleRevive();
    const r2 = await m2.run(['yes'], { live: holder(m2), relist: () => { if (seen) m2.roster({ builder: { session_id: 's1', plugin_version: VERSION, role_dir: m2.dir('builder') } }); return relist(m2); }, revive: rv2.fn, reviveOps: () => ({}) });
    assert.deepEqual(rv2.calls.map((c) => Boolean(c.dryRun)), [true], label);
    assert.match(r2.text, /not done: builder: it changed while the question was open \(it is no longer a stale holder\); nothing was changed/, label);
  }
});

test('migrate: apply restart step runs end to end through the real team-revive.js: the confirmed older session is stopped and started again, nothing else', async () => {
  const m = machine({ stale: [] });
  const RO = require('./lib/roster.js');
  for (const [id, v] of [['builder', '0.0.1'], ['builder-2', '0.0.1'], ['chief-of-staff', VERSION]]) RO.registerInstance(m.root, { instance: id, session_id: `s-${id}`, host: 'pc', model: 'opus', role_dir: m.dir(id), now: new Date().toISOString(), plugin_version: v });
  // a restart asks what a start asks: the role folder has the plugin, on the release
  require('./testing/installs.js').writeInstalls(m.config, ['builder', 'builder-2', 'chief-of-staff'].map((id) => m.dir(id)), VERSION);
  fs.mkdirSync(path.join(m.config, 'sessions'), { recursive: true });
  const live = [];
  ['builder', 'builder-2', 'chief-of-staff'].forEach((id, k) => {
    fs.writeFileSync(path.join(m.config, 'sessions', `${6100 + k}.json`), JSON.stringify({ pid: 6100 + k, sessionId: `s-${id}`, cwd: m.dir(id), bridgeSessionId: `session_${id}` }));
    live.push({ sessionId: `s-${id}`, cwd: m.dir(id), pid: 6100 + k, status: 'idle', name: `${id}@alpha` });
  });
  const stops = [];
  const spawned = [];
  const { fakeDirectory } = require('./testing/fake-service-directory.js');
  const ops = () => ({ live, relist: () => live, bd: { list: () => [] }, prs: [], alive: () => false, installed: VERSION, server: (pid) => ({ pid: pid - 1000, self: false }), stop: (s, c) => { stops.push([s, c]); return true; }, spawn: (bin, args, o) => { spawned.push({ args, cwd: o.cwd }); return 7001; }, systemdRun: null, sdFetch: fakeDirectory().fetch, home: m.home });
  // the start guard reads the process's own directory: run from one that is no role directory
  const cwd = process.cwd();
  process.chdir(m.base);
  let r;
  try { r = await m.run((qn) => (/Restart builder\?/.test(qn) ? 'y' : 'n'), { live, reviveOps: ops }); } finally { process.chdir(cwd); }
  assert.deepEqual(stops, [[5100, 6100]], r.text);
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].cwd, m.dir('builder'));
  assert.ok(spawned[0].args.includes('session_builder'), 'it reattaches the same link');
  assert.match(r.text, /changed: builder restarted \(pid 7001/);
  assert.match(r.text, /not done: builder-2 left running as it was/);
  assert.doesNotMatch(r.text, /role session chief-of-staff/, 'a current session is not listed');
  const rows = require('./lib/team-revive.js').ledger(m.root);
  assert.deepEqual(rows.filter((x) => /start|restart/.test(x.type)).map((x) => `${x.type} ${x.instance}`), ['restart builder']);
});

test('migrate: apply offers no restart the start pass would hold or skip, and a held lock or a failed unit start is not reported as done', async () => {
  const setup = () => { const m = machine({ ids: ['builder'], stale: [] }); m.roster({ builder: { session_id: 's1', plugin_version: '0.0.1', role_dir: m.dir('builder') } }); return m; };
  const live = (m) => [{ sessionId: 's1', cwd: m.dir('builder'), status: 'idle' }];
  const m = setup();
  const rv = fakeRevive({ held: 'restarted 10:00 onto x, and its session still records 0.0.1; not tried again' });
  const r = await m.run(() => { throw new Error('asked'); }, { live: live(m), revive: rv.fn, reviveOps: () => ({}) });
  assert.equal(r.asked.length, 0);
  assert.equal(rv.calls.length, 1, 'only the dry run');
  assert.match(r.text, /role session builder: not offered: Stale: builder .*held: restarted 10:00/);
  // one the pass would skip is not offered either
  const ms = setup();
  const rs = await ms.run(() => { throw new Error('asked'); }, { live: live(ms), revive: fakeRevive({ skip: 'served by cos.service, which the plugin did not write' }).fn, reviveOps: () => ({}) });
  assert.equal(rs.asked.length, 0);
  assert.match(rs.text, /role session builder: not offered: Stale: builder .*not restarted: served by cos\.service/);
  // restarted by another pass while the question was open: the yes restarts nothing
  const ml = setup();
  const rvl = fakeRevive({ later: VERSION });
  const rl = await ml.run(['y'], { live: live(ml), revive: rvl.fn, reviveOps: () => ({}) });
  assert.deepEqual(rvl.calls.map((c) => Boolean(c.dryRun)), [true, true], 'no real pass');
  assert.match(rl.text, /not done: builder: it changed while the question was open .*; nothing was changed/);
  // stopped, and the new one did not start (or a unit restart failed): changed in part, never 'Nothing was changed'
  for (const [res, said] of [[{ why: 'its Remote Control server stopped, and the new one did not start: spawn EACCES', stopped: true }, /changed: builder's old session was stopped and no new one runs/], [{ why: 'systemctl --user restart u.service failed: x', stopped: 'maybe' }, /changed: builder's old session may have been stopped/]]) {
    const mm = setup();
    const out = await mm.run(['y'], { live: live(mm), revive: fakeRevive({ result: res }).fn, reviveOps: () => ({}) });
    assert.match(out.text, said);
    assert.match(out.text, /Nothing was completed\. Not done, but changed in part \(see above\): session builder\./);
    assert.doesNotMatch(out.text, /Nothing was changed\./);
  }
  for (const [o, want, partial] of [[{ locked: true }, /not done: builder: another start pass holds the start lock/, false], [{ result: { unit: 'u.service', failed: true, why: 'u.service was not active' } }, /not done: builder: restarted, then u\.service was not active/, true], [{ result: { why: 'it became busy just before the stop' } }, /not done: builder: it became busy just before the stop/, false]]) {
    const mm = setup();
    const out = await mm.run(['y'], { live: live(mm), revive: fakeRevive(o).fn, reviveOps: () => ({}) });
    assert.match(out.text, want);
    assert.doesNotMatch(out.text, /Changed: session/);
    assert.match(out.text, partial ? /Nothing was completed\. Not done, but changed in part \(see above\): session builder\./ : /Nothing was changed\./);
  }
});

test('migrate: apply backs up a file the re-prepare removes (a retired expert) and prints its undo line', async () => {
  const m = machine({ ids: ['builder'] });
  const agents = path.join(m.dir('builder'), '.claude', 'agents');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, 'old-exp.md'), 'the old expert\n');
  fs.writeFileSync(path.join(m.dir('builder'), '.claude', '.delivery-managed-agents.json'), JSON.stringify({ agents: { 'old-exp': { sha256: 'x', source: 'x' } } }));
  const r = await m.run(['y']);
  assert.ok(!fs.existsSync(path.join(agents, 'old-exp.md')), 'the re-prepare removed it');
  assert.match(r.text, /removed: .*old-exp\.md/);
  const undo = r.text.split('\n').filter((l) => /undo: cp .*old-exp\.md/.test(l)).map((l) => l.replace(/^\s*undo: /, ''));
  assert.equal(undo.length, 1);
  execSync(undo[0]);
  assert.equal(fs.readFileSync(path.join(agents, 'old-exp.md'), 'utf8'), 'the old expert\n');
  assert.match(r.text, /backups made before any write: /);
});

const git = (cwd, ...a) => execSync(`git ${a.join(' ')}`, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
test('migrate: apply shows the clone origin change with its undo, reports a clone it creates, and leaves a clone with its own remote alone', async () => {
  const m = machine({ ids: ['builder', 'builder-2', 'builder-3'], stale: ['builder', 'builder-2', 'builder-3'] });
  git(m.root, 'init', '-q');
  git(m.root, 'remote', 'add', 'origin', 'https://example.invalid/alpha.git');
  // builder: a clone whose origin is the local project path (the usual); builder-2: its own remote; builder-3: no clone
  const mk = (id, origin) => { fs.rmSync(path.join(m.dir(id), 'project'), { recursive: true, force: true }); fs.mkdirSync(path.join(m.dir(id), 'project')); git(path.join(m.dir(id), 'project'), 'init', '-q'); git(path.join(m.dir(id), 'project'), 'remote', 'add', 'origin', origin); };
  mk('builder', m.root);
  mk('builder-2', 'https://example.invalid/mine.git');
  fs.rmSync(path.join(m.dir('builder-3'), 'project'), { recursive: true, force: true });
  git(m.root, '-c', 'user.email=a@b.c', '-c', 'user.name=n', 'commit', '-q', '--allow-empty', '-m', 'x');
  const b2 = hashTree(m.dir('builder-2'));
  const r = await m.run(() => 'y');
  assert.match(r.text, /the project clone's origin changes from .* to https:\/\/example\.invalid\/alpha\.git/);
  assert.match(r.text, /builder-2: clone has its own remote \(https:\/\/example\.invalid\/mine\.git, the project's is https:\/\/example\.invalid\/alpha\.git\): left alone, and the role with it/);
  assert.deepEqual(hashTree(m.dir('builder-2')), b2, 'that role is untouched');
  assert.equal(git(path.join(m.dir('builder'), 'project'), 'remote', 'get-url', 'origin'), 'https://example.invalid/alpha.git');
  const undo = r.text.split('\n').find((l) => /undo: git -C .* remote set-url origin/.test(l)).replace(/^\s*undo: /, '');
  execSync(undo);
  assert.equal(git(path.join(m.dir('builder'), 'project'), 'remote', 'get-url', 'origin'), m.root);
  assert.match(r.text, /the project clone .*builder-3\/project is missing and will be made/);
  assert.match(r.text, /created: .*builder-3\/project \(undo: rm -r /);
  assert.ok(fs.existsSync(path.join(m.dir('builder-3'), 'project', '.git')));
});

test('migrate: apply skips an instance id that is not a plain name, and a role directory not named for its instance, and runs no command', async () => {
  const m = machine({ ids: ['builder'], stale: [] });
  const evil = 'x; touch /ROOT/pwned';
  const rows = [{ item: 'role settings (3)', state: 'out of date', detail: 'd', act: { kind: 'settings', detail: 'd', instances: [evil, '../escape', 'builder'], dirs: [path.join(m.base, evil), path.join(m.base, 'escape'), path.join(m.base, 'elsewhere', 'builder-9')] } },
    { item: 'role session x', state: 'older session', detail: 'd', fix: 'f', act: { kind: 'session', instance: evil, idle: true, state: 'idle' } }];
  const t = hashTree(m.base);
  const r = await m.run(() => { throw new Error('asked'); }, { migrateReport: () => ({ text: 'report', products: [{ name: 'alpha', root: m.root, rows }] }) });
  assert.match(r.text, /"x; touch \/ROOT\/pwned" is not a plain instance id, so it is skipped/);
  assert.match(r.text, /"\.\.\/escape" is not a plain instance id/);
  assert.match(r.text, /builder: its recorded directory .* is not named for it, so it is left alone/);
  assert.deepEqual(hashTree(m.base), t);
});

test('migrate: apply lock is made exclusively; a held lock skips the product and names the lock path; a stale one is taken over', async () => {
  const m = machine({ ids: ['builder'] });
  const a = AP.lockOf(m.root);
  assert.equal(a.held, undefined);
  assert.equal(fs.readFileSync(a.file, 'utf8'), String(process.pid));
  // another apply run (the process is alive and its command line says start.js --apply): skipped, lock named
  const b = AP.lockOf(m.root, { applyRun: () => true });
  assert.equal(b.held, process.pid);
  const t = hashTree(m.base);
  const r = await m.run(() => { throw new Error('asked'); }, { applyRun: () => true });
  assert.match(r.text, new RegExp(`another --migrate --apply is running for it \\(pid ${process.pid}, lock ${lockFile(m).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`));
  assert.deepEqual(hashTree(m.base), t);
  // a live pid whose command line is not start.js --apply (this test process) is stale: moved aside, retaken
  const c = AP.lockOf(m.root);
  assert.equal(c.held, undefined);
  assert.equal(fs.readFileSync(c.file, 'utf8'), String(process.pid));
  assert.equal(AP.isApplyRun(process.pid), false);
  c.release();
  assert.ok(!fs.existsSync(lockFile(m)));
  // a dead pid is stale; two runs finding it cannot both take it
  const dead = spawn(process.execPath, ['-e', '0']);
  await new Promise((res) => dead.on('exit', res));
  fs.writeFileSync(lockFile(m), String(dead.pid));
  const d = AP.lockOf(m.root);
  const e = AP.lockOf(m.root, { applyRun: () => true });
  assert.equal(d.held, undefined);
  assert.equal(e.held, process.pid);
  d.release();
  // the move aside fails: the lock stays as it was and the run is not granted it
  fs.writeFileSync(lockFile(m), String(dead.pid));
  const fsx = Object.assign(Object.create(fs), { renameSync: () => { throw new Error('rename failed'); } });
  const f = AP.lockOf(m.root, { fsx });
  assert.ok(f.held);
  assert.equal(fs.readFileSync(lockFile(m), 'utf8'), String(dead.pid));
  // a lock another run took between our read and our rename is put back, not removed
  fs.rmSync(lockFile(m));
  fs.writeFileSync(lockFile(m), String(dead.pid));
  const swap = Object.assign(Object.create(fs), { renameSync: (from, to) => { fs.writeFileSync(from, String(process.pid)); return fs.renameSync(from, to); } });
  const g = AP.lockOf(m.root, { fsx: swap });
  assert.equal(g.held, process.pid);
  assert.equal(fs.readFileSync(lockFile(m), 'utf8'), String(process.pid), 'the live run keeps its lock');
});

test('migrate: apply a stale lock is moved aside and the apply goes on; the lock is gone afterwards even when a step throws', async () => {
  const m = machine({ ids: ['builder'] });
  fs.mkdirSync(path.dirname(lockFile(m)), { recursive: true });
  fs.writeFileSync(lockFile(m), '999999999');
  await m.run(['y']);
  assert.ok(!wantsRepreparing(m, 'builder'));
  assert.ok(!fs.existsSync(lockFile(m)));
  assert.deepEqual(fs.readdirSync(path.dirname(lockFile(m))), [], 'no stale-lock file is left');
  const m2 = machine({ ids: ['builder'] });
  await assert.rejects(m2.run(() => { throw new Error('prompt broke'); }), /prompt broke/);
  assert.ok(!fs.existsSync(lockFile(m2)));
});

test('migrate: apply is refused from a script, a pipe and a role session, takes no --yes or -y, and no variable answers for the owner', async () => {
  const m = machine({ ids: ['builder'] });
  const t = hashTree(m.base);
  const out = [];
  const go = (argv, o = {}) => START.main(argv, { env: m.env, write: (s) => out.push(s), apply: { sd: m.sd, live: [], home: m.home, cwd: m.base, ...o } });
  const base = ['--migrate', '--apply', '--project', m.root];
  assert.equal(await go(base), 2, 'under the test runner stdin is no terminal');
  assert.match(out.join(''), /needs a terminal for both input and output/);
  assert.equal(await go(base, { isTty: (s) => s === process.stdin }), 2, 'output piped');
  assert.equal(await go(base, { isTty: (s) => s === process.stdout }), 2, 'input piped');
  assert.equal(await go([...base, '--yes']), 2);
  assert.match(out.join(''), /--yes/);
  assert.equal(await go([...base, '-y']), 2);
  assert.equal(await go(['--apply', '--project', m.root]), 2);
  for (const k of ['DELIVERY_ROLE', 'DELIVERY_ROLE_ID', 'DELIVERY_ROLE_DIR']) {
    const o2 = [];
    const code = await START.main(base, { env: { ...m.env, [k]: 'x' }, write: (s) => o2.push(s), apply: { isTty: () => true, sd: m.sd, live: [], home: m.home, cwd: m.base } });
    assert.equal(code, 2, k);
    assert.match(o2.join(''), /outside any role session/);
  }
  // a role directory above the working directory refuses it too
  const o3 = [];
  assert.equal(await START.main(base, { env: m.env, write: (s) => o3.push(s), apply: { isTty: () => true, sd: m.sd, live: [], home: m.home, cwd: m.dir('builder') } }), 2);
  assert.deepEqual(hashTree(m.base), t, 'every refusal changed nothing');
  // variables an owner might hope answer for them do nothing: the empty line is the only answer here
  const r = await machine({ ids: ['builder'] }).run([''], { env: { ...m.env, DELIVERY_YES: '1', YES: '1', ASSUME_YES: 'true', CI: 'true' } });
  assert.match(r.text, /not done: builder left as it was/);
  assert.ok(!/(^|\n)\s*--yes/.test(require('fs').readFileSync(path.join(__dirname, 'start.js'), 'utf8').split('const USAGE')[1].split('const KNOWN')[0]));
});

test('migrate: a plain --migrate and --help change nothing and do not mention a yes flag', () => {
  const m = machine({ ids: ['builder'] });
  const t = hashTree(m.base);
  const text = START.migrate({ projects: [m.root], env: m.env, sd: m.sd, live: [], home: m.home }).join('\n');
  assert.match(text, /role settings \(1\) {2}out of date/);
  assert.deepEqual(hashTree(m.base), t);
  const out = [];
  START.main(['--help'], { write: (s) => out.push(s) });
  assert.match(out.join(''), /--migrate --apply/);
  assert.ok(!/--yes|-y\b/.test(out.join('')));
});

test('migrate: --install names the product whose missing units apply offers; it goes only with --migrate --apply', async () => {
  const m = machine({ ids: ['chief-of-staff'], stale: [] });
  const out = [];
  assert.equal(await START.main(['--migrate', '--install', 'alpha', '--project', m.root], { env: m.env, write: (s) => out.push(s) }), 2);
  assert.match(out.join(''), /--install goes with --migrate --apply/);
  const { PassThrough } = require('stream');
  const run = async (extra) => {
    const stdin = new PassThrough(); const stdout = new PassThrough(); let text = '';
    stdout.on('data', (d) => { text += d; });
    stdin.end();
    await START.main(['--migrate', '--apply', '--project', m.root, ...extra], { env: m.env, write: (s) => { text += s; }, apply: { isTty: () => true, stdin, stdout, sd: m.sd, live: [], home: m.home, cwd: m.base, applyDeps: { runFix: () => { throw new Error('ran'); } } } });
    return text;
  };
  assert.match(await run(['--install', 'alpha']), /Install role unit chief-of-staff for alpha\? \[y\/N\]/);
  assert.doesNotMatch(await run([]), /Install /);
});

// ---- a real child process at the prompt, and real signals ----
// The child runs start.js main with an injected terminal check and a piped stdin that is never written: it waits
// at the first prompt, as a person's terminal would. Its output is read to know it is waiting. The processes above
// it are given as a shell's outside any session (testing/fake-procs.js): its own are this suite's sandbox, from
// which nothing is applied (lib/session-identity.js hidden).
function child(m, { stdin = 'pipe' } = {}) {
  const code = `const S = require(${JSON.stringify(path.join(__dirname, 'start.js'))});
Promise.resolve(S.main(['--migrate', '--apply', '--project', ${JSON.stringify(m.root)}], { env: ${JSON.stringify(m.env)}, write: (s) => process.stdout.write(s), apply: { isTty: () => true, procs: require(${JSON.stringify(path.join(__dirname, 'testing', 'fake-procs.js'))}).noSession(), sd: () => 'LoadState=not-found\\n', live: [], home: ${JSON.stringify(m.home)}, cwd: ${JSON.stringify(m.base)} } })).then((c) => { process.exitCode = c; });`;
  const p = spawn(process.execPath, ['-e', code], { stdio: [stdin, 'pipe', 'pipe'], env: { ...m.env, NODE_PATH: '' } });
  const r = { p, out: '', exit: null };
  p.stdout.on('data', (d) => { r.out += d; });
  r.done = new Promise((res) => p.on('exit', (code2, sig) => { r.exit = { code: code2, sig }; res(r.exit); }));
  r.waiting = () => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error(`no prompt: ${r.out}`)), 20000); const i = setInterval(() => { if (/Re-prepare builder\? \[y\/N\]/.test(r.out)) { clearInterval(i); clearTimeout(t); res(); } }, 25); });
  return r;
}
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
  test(`migrate: apply a real ${sig} sent to a run waiting at the prompt ends it with ${code}, releases the lock and changes nothing`, async () => {
    const m = machine({ ids: ['builder'] });
    const t = hashTree(m.base);
    const c = child(m);
    await c.waiting();
    assert.equal(fs.readFileSync(lockFile(m), 'utf8'), String(c.p.pid), 'the lock is held while it waits');
    const mid = hashTree(m.base);
    delete mid[lockFile(m)];
    assert.deepEqual(mid, t);
    c.p.kill(sig);
    const exit = await Promise.race([c.done, new Promise((res) => setTimeout(() => res('hung'), 15000))]);
    if (exit === 'hung') { c.p.kill('SIGKILL'); assert.fail(`${sig} did not end the run`); }
    assert.equal(exit.code, code);
    assert.ok(!fs.existsSync(lockFile(m)), 'the lock is released');
    assert.deepEqual(hashTree(m.base), t, 'nothing was changed');
    assert.match(c.out, /nothing further was applied/);
  });
}
test('migrate: apply end of input at the prompt ends the run cleanly with the lock released', async () => {
  const m = machine({ ids: ['builder'] });
  const t = hashTree(m.base);
  const c = child(m);
  await c.waiting();
  c.p.stdin.end();
  const exit = await Promise.race([c.done, new Promise((res) => setTimeout(() => res('hung'), 15000))]);
  if (exit === 'hung') { c.p.kill('SIGKILL'); assert.fail('end of input did not end the run'); }
  assert.equal(exit.code, 0);
  assert.match(c.out, /Input ended; nothing further was applied/);
  assert.ok(!fs.existsSync(lockFile(m)));
  assert.deepEqual(hashTree(m.base), t);
});
test('migrate: apply a typed yes sent to a real child applies that step and nothing else', async () => {
  const m = machine({ ids: ['builder'] });
  const c = child(m);
  await c.waiting();
  c.p.stdin.write('yes\n');
  c.p.stdin.end();
  const exit = await c.done;
  assert.equal(exit.code, 0);
  assert.ok(!wantsRepreparing(m, 'builder'));
  assert.ok(!fs.existsSync(lockFile(m)));
});

test('migrate: apply a terminal closed under a waiting run ends it without a stack trace and releases the lock', async (t) => {
  try { execSync('python3 -c "import pty"', { stdio: 'ignore' }); } catch (err) { t.skip('no python3 pty'); return; }
  const m = machine({ ids: ['builder'] });
  const code = `const S = require(${JSON.stringify(path.join(__dirname, 'start.js'))});
Promise.resolve(S.main(['--migrate', '--apply', '--project', ${JSON.stringify(m.root)}], { env: ${JSON.stringify(m.env)}, write: (s) => process.stdout.write(s), apply: { procs: require(${JSON.stringify(path.join(__dirname, 'testing', 'fake-procs.js'))}).noSession(), sd: () => 'LoadState=not-found\\n', live: [], home: ${JSON.stringify(m.home)}, cwd: ${JSON.stringify(m.base)} } })).then((c) => { process.exitCode = c; });`;
  const py = `
import pty, os, sys, subprocess, time, json, select
m, s = pty.openpty()
p = subprocess.Popen([sys.argv[1], '-e', sys.argv[2]], stdin=s, stdout=s, stderr=subprocess.PIPE, preexec_fn=os.setsid)
os.close(s)
buf = b''
end = time.time() + 20
while b'Re-prepare' not in buf and time.time() < end:
    if select.select([m], [], [], 0.2)[0]:
        try: buf += os.read(m, 4096)
        except OSError: break
lock_held = os.path.exists(sys.argv[3])
os.close(m)
try: rc = p.wait(timeout=15)
except Exception:
    p.kill(); rc = 'hung'
err = p.stderr.read().decode()
print(json.dumps({'rc': rc, 'err': err, 'prompt': b'Re-prepare' in buf, 'lock_held': lock_held}))
`;
  const out = await new Promise((res, rej) => { const c = spawn('python3', ['-c', py, process.execPath, code, lockFile(m)]); let o = ''; c.stdout.on('data', (d) => { o += d; }); c.on('exit', () => res(o)); c.on('error', rej); });
  const r = JSON.parse(out.trim().split('\n').pop());
  assert.ok(r.prompt && r.lock_held, 'it was waiting at the prompt holding the lock');
  assert.notEqual(r.rc, 'hung');
  assert.equal(r.rc, 129);
  assert.doesNotMatch(r.err, /\n\s+at |setRawMode|Error:/, `no stack trace: ${r.err}`);
  assert.ok(!fs.existsSync(lockFile(m)), 'the lock is released');
});

// ---- the terminal handlers, driven directly: fake streams, a fake process, a recorded exit ----
const { PassThrough } = require('stream');
const { EventEmitter } = require('events');
function waiting(m) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const proc = new EventEmitter();
  const exits = [];
  let rl = null;
  const createInterface = (o) => { rl = require('readline').createInterface(o); return rl; };
  const done = AP.runApply([m.root], m.deps(), { stdin, stdout, proc, exit: (c) => exits.push(c), createInterface });
  const ready = new Promise((res) => { let out = ''; stdout.on('data', (d) => { out += d; if (/Re-prepare builder\? \[y\/N\]/.test(out)) res(); }); });
  return { stdin, stdout, proc, exits, rl: () => rl, done, ready };
}
const eio = (syscall) => Object.assign(new Error(`${syscall} EIO`), { code: 'EIO', syscall });
for (const [name, fire] of [['readline', (w) => w.rl().emit('error', eio('read'))], ['stdin', (w) => w.stdin.emit('error', eio('read'))], ['stdout', (w) => w.stdout.emit('error', eio('write'))], ['a setRawMode failure of the process', (w) => w.proc.emit('uncaughtException', eio('setRawMode'))], ['a read EIO of the process', (w) => w.proc.emit('uncaughtException', eio('read'))]]) {
  test(`migrate: apply an error from ${name} at the prompt exits 129 with the lock released and nothing changed`, async () => {
    const m = machine({ ids: ['builder'] });
    const t = hashTree(m.base);
    const w = waiting(m);
    await w.ready;
    assert.ok(fs.existsSync(lockFile(m)));
    fire(w);
    assert.deepEqual(w.exits, [129]);
    assert.ok(!fs.existsSync(lockFile(m)), 'the lock is released');
    w.stdin.end();
    await w.done;
    assert.deepEqual(hashTree(m.base), t);
  });
}
test('migrate: apply a signal or an error that is not a closed terminal is not swallowed, and the lock is still released', async () => {
  for (const err of [new TypeError('x is not a function'), Object.assign(new Error('disk'), { code: 'EIO', syscall: 'write' }), Object.assign(new Error('disk'), { code: 'EIO', syscall: 'open' }), Object.assign(new Error('nope'), { code: 'EACCES', syscall: 'read' })]) {
    const m = machine({ ids: ['builder'] });
    const w = waiting(m);
    await w.ready;
    assert.throws(() => w.proc.emit('uncaughtException', err), (e) => e === err);
    assert.deepEqual(w.exits, [], 'it is not taken for a closed terminal');
    assert.ok(!fs.existsSync(lockFile(m)), 'the lock is released on the rethrow path');
    w.stdin.end();
    await w.done;
  }
});
test('migrate: apply the process exit hook releases the lock when the run is ended without a handler running', async () => {
  const m = machine({ ids: ['builder'] });
  const w = waiting(m);
  await w.ready;
  assert.ok(fs.existsSync(lockFile(m)));
  w.proc.emit('exit', 1);
  assert.ok(!fs.existsSync(lockFile(m)));
  w.stdin.end();
  await w.done;
});
test('migrate: apply a re-prepare that throws is said not done, is not counted as applied and releases the lock', async () => {
  const m = machine({ ids: ['builder'] });
  const PR = require('./prepare-role.js');
  const prev = PR.prepareRole;
  PR.prepareRole = () => { fs.writeFileSync(m.settings('builder'), '{"half":true}'); throw new Error('prepare broke halfway'); };
  try {
    const r = await m.run(['y']);
    assert.match(r.text, /not done: builder: prepare broke halfway/);
    assert.match(r.text, /it had already changed:/);
    assert.match(r.text, /undo: cp /);
    assert.doesNotMatch(r.text, /changed: builder re-prepared/);
    assert.doesNotMatch(r.text, /Changed: settings/);
    // files did change: the last line says so, never 'Nothing was changed'
    assert.match(r.text, /Nothing was completed\. Not done, but changed in part \(see above\): settings builder\./);
    assert.doesNotMatch(r.text, /Nothing was changed/);
    assert.ok(!fs.existsSync(lockFile(m)));
  } finally { PR.prepareRole = prev; }
});
test('migrate: apply a project clone that is a symlink, or resolves outside the role directory, is refused and its repository is not written', async () => {
  const m = machine({ ids: ['builder'] });
  git(m.root, 'init', '-q');
  git(m.root, 'remote', 'add', 'origin', 'https://example.invalid/alpha.git');
  const real = path.join(m.base, 'someone-elses-repo');
  fs.mkdirSync(real);
  git(real, 'init', '-q');
  git(real, 'remote', 'add', 'origin', m.root);
  fs.rmSync(path.join(m.dir('builder'), 'project'), { recursive: true, force: true });
  fs.symlinkSync(real, path.join(m.dir('builder'), 'project'));
  const t = hashTree(real);
  const b = bytes(m.settings('builder'));
  const r = await m.run(() => 'y');
  assert.match(r.text, /builder: .*builder\/project is a symlink, so it is left alone and nothing is written for it/);
  assert.equal(r.asked.length, 0);
  assert.equal(git(real, 'remote', 'get-url', 'origin'), m.root);
  assert.deepEqual(hashTree(real), t);
  assert.deepEqual(bytes(m.settings('builder')), b);
  // a clone directory that is real but whose parent path resolves elsewhere: the role directory itself is a link
  const m2 = machine({ ids: ['builder'] });
  const outside = path.join(m2.base, 'outside');
  fs.mkdirSync(path.join(outside, '.git'), { recursive: true });
  fs.rmSync(path.join(m2.dir('builder'), 'project'), { recursive: true, force: true });
  fs.symlinkSync(outside, path.join(m2.dir('builder'), 'project'));
  assert.match((await m2.run(() => 'y')).text, /is a symlink, so it is left alone/);
});

// a clone whose .git is not its own directory: the repository it points at is another one, and is never written
test('migrate: apply a clone whose .git is a symlink, a gitfile, a worktree or a shared repository is refused and the foreign repository is not written', async () => {
  const cases = {
    'a symlink': [(clone, foreign) => fs.symlinkSync(path.join(foreign, '.git'), path.join(clone, '.git')), 'a symlink pointing elsewhere'],
    'a dangling symlink': [(clone) => fs.symlinkSync(path.join(clone, 'nowhere'), path.join(clone, '.git')), 'a symlink pointing elsewhere'],
    'a gitfile': [(clone, foreign) => fs.writeFileSync(path.join(clone, '.git'), `gitdir: ${path.join(foreign, '.git')}\n`), 'a file pointing elsewhere'],
    'a submodule gitfile': [(clone, foreign) => fs.writeFileSync(path.join(clone, '.git'), `gitdir: ${path.join(foreign, '.git', 'modules', 'sub')}\n`), 'a file pointing elsewhere'],
    'a commondir': [(clone, foreign) => { git(clone, 'init', '-q'); fs.writeFileSync(path.join(clone, '.git', 'commondir'), `${path.join(foreign, '.git')}\n`); }, 'a repository that shares another one'],
    'a core.worktree elsewhere': [(clone, foreign) => { git(clone, 'init', '-q'); git(clone, 'config', 'core.worktree', foreign); }, "not this directory's own repository"],
    'a config symlink': [(clone, foreign) => { git(clone, 'init', '-q'); fs.rmSync(path.join(clone, '.git', 'config')); fs.symlinkSync(path.join(foreign, '.git', 'config'), path.join(clone, '.git', 'config')); }, 'a repository whose config is a symlink'],
  };
  for (const [name, [plant, words]] of Object.entries(cases)) {
    const m = machine({ ids: ['builder'] });
    git(m.root, 'init', '-q');
    git(m.root, 'remote', 'add', 'origin', 'https://example.invalid/alpha.git');
    const foreign = path.join(m.base, 'foreign');
    fs.mkdirSync(path.join(foreign, '.git', 'modules', 'sub'), { recursive: true });
    git(foreign, 'init', '-q');
    git(foreign, 'remote', 'add', 'origin', m.root); // the origin a re-prepare would reset
    const clone = path.join(m.dir('builder'), 'project');
    fs.rmSync(clone, { recursive: true, force: true });
    fs.mkdirSync(clone);
    plant(clone, foreign);
    const cfg = bytes(path.join(foreign, '.git', 'config'));
    const b = bytes(m.settings('builder'));
    const r = await m.run(() => 'y');
    assert.ok(r.text.includes(`project/.git is ${words}`) && /: left alone, nothing is written for it/.test(r.text), `${name}: ${r.text}`);
    assert.doesNotMatch(r.text, /own remote/, name);
    assert.equal(r.asked.length, 0, name);
    assert.deepEqual(bytes(path.join(foreign, '.git', 'config')), cfg, `${name}: the foreign repository is not written`);
    assert.deepEqual(bytes(m.settings('builder')), b, `${name}: nothing is written for the role`);
  }
});
test('migrate: apply a GIT_DIR in the owner\'s environment does not make the clone look foreign', async () => {
  const m = machine({ ids: ['builder'] });
  const prev = process.env.GIT_DIR;
  process.env.GIT_DIR = path.join(m.base, 'elsewhere.git');
  try { assert.equal((await m.run(() => 'n')).asked.length, 1); } finally { if (prev === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = prev; }
});
test('migrate: apply a clone that is its own repository is still offered, and a nested repository inside it is not its .git', async () => {
  const m = machine({ ids: ['builder'] });
  const clone = path.join(m.dir('builder'), 'project');
  git(clone, 'init', '-q');
  git(path.join(m.base), 'init', '-q'); // a repository above the role directory changes nothing
  const r = await m.run(() => 'y');
  assert.equal(r.asked.length, 1);
  assert.ok(!wantsRepreparing(m, 'builder'));
});

// ---- the clone is checked again after the question, before the write, and git is kept off a foreign repository ----
function foreignRepo(m, origin = null) {
  const foreign = path.join(m.base, 'foreign');
  fs.mkdirSync(foreign);
  git(foreign, 'init', '-q');
  git(foreign, 'remote', 'add', 'origin', origin || m.root); // the origin a re-prepare would reset
  return foreign;
}
function withRemote(m) { git(m.root, 'init', '-q'); git(m.root, 'remote', 'add', 'origin', 'https://example.invalid/alpha.git'); }
const swapClone = (m, how, foreign) => {
  const clone = path.join(m.dir('builder'), 'project');
  fs.rmSync(clone, { recursive: true, force: true });
  fs.mkdirSync(clone);
  if (how === 'symlink') fs.symlinkSync(path.join(foreign, '.git'), path.join(clone, '.git'));
  else fs.writeFileSync(path.join(clone, '.git'), `gitdir: ${path.join(foreign, '.git')}\n`);
};
for (const how of ['symlink', 'gitfile']) {
  test(`migrate: apply a clone swapped for a ${how} to a foreign repository while the question was open is refused before any backup or write`, async () => {
    const m = machine({ ids: ['builder'] });
    withRemote(m);
    git(path.join(m.dir('builder'), 'project'), 'remote', 'add', 'origin', m.root);
    const foreign = foreignRepo(m);
    const cfg = bytes(path.join(foreign, '.git', 'config'));
    const t = hashTree(m.dir('builder'));
    const r = await m.run(async () => { swapClone(m, how, foreign); return 'y'; });
    assert.match(r.text, /it changed while the question was open; nothing was changed/);
    assert.doesNotMatch(r.text, /changed: builder re-prepared|undo:/);
    assert.deepEqual(bytes(path.join(foreign, '.git', 'config')), cfg, 'the foreign repository is not written');
    assert.deepEqual(fs.readdirSync(path.join(m.dir('builder'), '.claude')).filter((n) => /\.bak/.test(n)), [], 'no backup was made');
    assert.equal(crypto.createHash('sha256').update(bytes(m.settings('builder'))).digest('hex'), t[m.settings('builder')], 'the settings are untouched');
    assert.ok(wantsRepreparing(m, 'builder'), 'the role was not re-prepared');
  });
  test(`migrate: apply a clone swapped for a ${how} after the checks, as the first backup is made, is stopped inside the re-prepare and not counted as applied`, async () => {
    const m = machine({ ids: ['builder'] });
    withRemote(m);
    git(path.join(m.dir('builder'), 'project'), 'remote', 'add', 'origin', m.root);
    const foreign = foreignRepo(m);
    const cfg = bytes(path.join(foreign, '.git', 'config'));
    let swapped = false;
    const fsx = Object.assign(Object.create(fs), { copyFileSync: (...a) => { if (!swapped) { swapped = true; swapClone(m, how, foreign); } return fs.copyFileSync(...a); } });
    const r = await m.run(['y'], { fsx });
    assert.ok(swapped);
    assert.match(r.text, /not done: builder: .*it changed after the question; left alone/);
    assert.doesNotMatch(r.text, /changed: builder re-prepared/);
    assert.ok(!/undo: .*foreign/.test(r.text), 'no undo line names the foreign repository');
    assert.deepEqual(bytes(path.join(foreign, '.git', 'config')), cfg, 'the foreign repository is not written');
  });
}
test('migrate: apply with GIT_DIR, GIT_WORK_TREE, GIT_COMMON_DIR or GIT_CONFIG_* in the environment does what a clean environment does', async () => {
  const run = async (dirty) => {
    const m = machine({ ids: ['builder', 'builder-2'], stale: ['builder', 'builder-2'] });
    withRemote(m);
    const foreign = foreignRepo(m);
    const cfg = bytes(path.join(foreign, '.git', 'config'));
    // builder: a clone whose origin is the project path; builder-2: no clone yet
    git(path.join(m.dir('builder'), 'project'), 'remote', 'add', 'origin', m.root);
    fs.rmSync(path.join(m.dir('builder-2'), 'project'), { recursive: true, force: true });
    const saved = {};
    const vars = { GIT_DIR: path.join(foreign, '.git'), GIT_WORK_TREE: foreign, GIT_COMMON_DIR: path.join(foreign, '.git'), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'remote.origin.url', GIT_CONFIG_VALUE_0: 'https://evil.invalid/x.git' };
    if (dirty) for (const [k, v] of Object.entries(vars)) { saved[k] = process.env[k]; process.env[k] = v; }
    let r;
    try { r = await m.run(() => 'y'); } finally { for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
    const origin = (id) => execSync('git remote get-url origin', { cwd: path.join(m.dir(id), 'project') }).toString().trim();
    assert.deepEqual(bytes(path.join(foreign, '.git', 'config')), cfg);
    return { b1: origin('builder'), b2: origin('builder-2'), undo: /undo: git -C .*builder\/project remote set-url origin /.test(r.text), created: /created: .*builder-2\/project \(undo: rm -r /.test(r.text), changed: (r.text.match(/changed: builder(-2)? re-prepared/g) || []).length };
  };
  const clean = await run(false);
  assert.deepEqual(clean, { b1: 'https://example.invalid/alpha.git', b2: 'https://example.invalid/alpha.git', undo: true, created: true, changed: 2 });
  assert.deepEqual(await run(true), clean);
});
test('migrate: apply a clone directory swapped for a link to a foreign clone during the re-prepare is not done, with no undo line naming it', async () => {
  const PR = require('./prepare-role.js');
  const prev = PR.prepareRole;
  for (const missing of [false, true]) {
    const m = machine({ ids: ['builder'] });
    withRemote(m);
    const foreign = foreignRepo(m, 'https://example.invalid/other.git');
    const cfg = bytes(path.join(foreign, '.git', 'config'));
    const clone = path.join(m.dir('builder'), 'project');
    if (missing) fs.rmSync(clone, { recursive: true, force: true }); else git(clone, 'remote', 'add', 'origin', m.root);
    PR.prepareRole = (o) => { const out = prev(o); fs.rmSync(clone, { recursive: true, force: true }); fs.symlinkSync(foreign, clone); return out; };
    try {
      const r = await m.run(['y']);
      assert.match(r.text, /not done: builder: it changed during the step/, `missing=${missing}`);
      assert.doesNotMatch(r.text, /set-url origin|created: .*project|changed: builder re-prepared/, `missing=${missing}`);
      assert.deepEqual(bytes(path.join(foreign, '.git', 'config')), cfg);
      assert.match(r.text, /undo: cp /, 'the files it did change still have their undo lines');
    } finally { PR.prepareRole = prev; }
  }
  // a clone whose .git alone was swapped during the step
  const m2 = machine({ ids: ['builder'] });
  withRemote(m2);
  const f2 = foreignRepo(m2, 'https://example.invalid/other.git');
  const c2 = path.join(m2.dir('builder'), 'project');
  git(c2, 'remote', 'add', 'origin', m2.root);
  PR.prepareRole = (o) => { const out = prev(o); fs.rmSync(path.join(c2, '.git'), { recursive: true, force: true }); fs.symlinkSync(path.join(f2, '.git'), path.join(c2, '.git')); return out; };
  try { assert.doesNotMatch((await m2.run(['y'])).text, /set-url origin/); } finally { PR.prepareRole = prev; }
});
test('migrate: apply git is run without GIT_EXEC_PATH, GIT_TEMPLATE_DIR and the redirecting variables, and keeps the transport settings', async () => {
  const m = machine({ ids: ['builder'] });
  withRemote(m);
  fs.rmSync(path.join(m.dir('builder'), 'project'), { recursive: true, force: true });
  const bin = path.join(m.base, 'bin');
  fs.mkdirSync(bin);
  const log = path.join(m.base, 'env.log');
  const realGit = execSync('command -v git', { shell: '/bin/sh' }).toString().trim();
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$1|$GIT_EXEC_PATH|$GIT_TEMPLATE_DIR|$GIT_DIR|$GIT_CONFIG_COUNT|$GIT_SSH_COMMAND" >> ${log}\nexec ${realGit} "$@"\n`, { mode: 0o755 });
  const saved = { PATH: process.env.PATH };
  Object.assign(process.env, { PATH: `${bin}:${process.env.PATH}`, GIT_EXEC_PATH: path.join(m.base, 'no-exec'), GIT_TEMPLATE_DIR: path.join(m.base, 'no-tpl'), GIT_DIR: path.join(m.base, 'no-dir'), GIT_CONFIG_COUNT: '0', GIT_SSH_COMMAND: 'my-ssh' });
  try { await m.run(['y']); } finally { for (const k of ['GIT_EXEC_PATH', 'GIT_TEMPLATE_DIR', 'GIT_DIR', 'GIT_CONFIG_COUNT', 'GIT_SSH_COMMAND']) delete process.env[k]; process.env.PATH = saved.PATH; }
  const lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  assert.ok(lines.some((l) => /^(-C|clone|--git-dir|remote)/.test(l)), 'git was called through the shim');
  const prepare = lines.filter((l) => /^(clone|--git-dir|remote)/.test(l));
  assert.ok(prepare.length >= 1);
  for (const l of prepare) assert.equal(l.split('|').slice(1, 5).join('|'), '|||', `a redirect reached git: ${l}`);
  assert.ok(prepare.every((l) => l.endsWith('|my-ssh')), 'the owner\'s transport setting is kept');
});
test('migrate: apply a missing clone replaced by a link to a foreign directory after the checks is not cloned into it', async () => {
  const m = machine({ ids: ['builder'] });
  withRemote(m);
  const foreign = path.join(m.base, 'foreign-dir');
  fs.mkdirSync(foreign);
  const clone = path.join(m.dir('builder'), 'project');
  fs.rmSync(clone, { recursive: true, force: true });
  const fsx = Object.assign(Object.create(fs), { copyFileSync: (...a) => { try { fs.symlinkSync(foreign, clone); } catch (err) { /* once */ } return fs.copyFileSync(...a); } });
  const r = await m.run(['y'], { fsx });
  assert.match(r.text, /not done: builder: .*is a symlink: it changed after the question; left alone/);
  assert.deepEqual(fs.readdirSync(foreign), [], 'nothing was cloned into the foreign directory');
});
test('migrate: apply sets the clone origin through the git and work-tree directories it just verified', async () => {
  const m = machine({ ids: ['builder'] });
  withRemote(m);
  git(path.join(m.dir('builder'), 'project'), 'remote', 'add', 'origin', m.root);
  const bin = path.join(m.base, 'bin');
  fs.mkdirSync(bin);
  const log = path.join(m.base, 'git.log');
  const realGit = execSync('command -v git', { shell: '/bin/sh' }).toString().trim();
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$@" >> ${log}\nexec ${realGit} "$@"\n`, { mode: 0o755 });
  const prev = process.env.PATH;
  process.env.PATH = `${bin}:${prev}`;
  try { await m.run(['y']); } finally { process.env.PATH = prev; }
  const setUrl = fs.readFileSync(log, 'utf8').split('\n').filter((l) => /remote set-url origin/.test(l));
  assert.equal(setUrl.length, 1);
  assert.match(setUrl[0], /^--git-dir=\S+\/project\/\.git --work-tree=\S+\/project remote set-url origin /);
});

// team-runtime-28: the front door step. A fake systemctl that answers show and is-active and records
// every write; git runs for real in the scratch home; the service directory is a fake.
const FD = require('./lib/front-door.js');
const HMS = require('./host-manager.js');
const { fakeDirectory } = require('./testing/fake-service-directory.js');
function frontDoorMachine() {
  const m = machine({ ids: ['builder'], stale: [] });
  m.writes = [];
  m.sd = (cmd, args) => {
    m.calls.push([cmd, ...args].join(' '));
    if (cmd !== 'systemctl') throw new Error(`${cmd} not faked`);
    if (args.includes('show')) return 'LoadState=not-found\nActiveState=inactive\n';
    if (args.includes('is-active')) return 'inactive\n';
    if (args.includes('daemon-reload') || args.includes('enable') || args.includes('disable')) { m.writes.push(args.join(' ')); return ''; }
    throw new Error(`systemctl ${args.join(' ')}: not faked`);
  };
  m.dirFake = fakeDirectory();
  m.fd = () => FD.plan({ env: m.env, home: m.home });
  // the writer also checks the process's own directory: run from the scratch machine, not the test runner's
  m.front = async (answers, more = {}) => {
    const was = process.cwd();
    process.chdir(m.base);
    try { return await m.run(answers, { install: ['front-door'], has: () => true, sdFetch: m.dirFake.fetch, ...more }); } finally { process.chdir(was); }
  };
  return m;
}

test('front door step shows undo and defaults to no', async () => {
  const m = frontDoorMachine();
  const p = m.fd();
  // not named with --install: reported, not asked
  const quiet = await m.run(['']);
  assert.match(quiet.text, /front door \(absent\): not offered: installing it is your choice; to be asked, run again with --install front-door/);
  assert.ok(!quiet.asked.some((x) => /front door/.test(x)));
  for (const a of ['', 'no', 'yes please', 'n', null]) {
    const r = await m.front(a === null ? [] : [a, '']);
    assert.match(r.asked[0] || '', /Install the front door delivery-front-door\.service on pc\? \[y\/N\]/, JSON.stringify(a));
    // before the question: the command line, the directory outside every role directory, the unit and the undo
    assert.match(r.text, /it will run: claude remote-control --name pc --spawn worktree --capacity 4/);
    assert.ok(r.text.includes(`in ${p.s.dir}, outside every role directory`));
    assert.ok(!p.s.dir.startsWith(path.join(m.base, 'alpha-team')), 'not under any role directory');
    assert.ok(r.text.includes(`it will write ${p.s.file}:`) && r.text.includes('      ExecStart=/usr/bin/env "claude" "remote-control" "--name" "pc" "--spawn" "worktree" "--capacity" "4"'));
    assert.ok(r.text.includes(`      systemctl --user disable --now delivery-front-door.service\n      rm -f ${p.s.file}\n      systemctl --user daemon-reload\n      rm -rf ${p.s.dir}`), r.text);
    assert.equal(fs.existsSync(p.s.file), false, `${JSON.stringify(a)} installs nothing`);
    assert.equal(fs.existsSync(p.s.dir), false);
    assert.deepEqual(m.writes, []);
  }
  for (const a of ['y', ' YES ']) {
    const n = frontDoorMachine();
    const r = await n.front([a, '']);
    assert.match(r.text, /changed: front door installed \(delivery-front-door\.service\)/, r.text);
    assert.equal(fs.readFileSync(n.fd().s.file, 'utf8'), n.fd().body);
    assert.ok(fs.existsSync(path.join(n.fd().s.dir, '.git')), 'a git repository for worktree mode');
    assert.deepEqual(n.writes, ['--user daemon-reload', '--user enable --now delivery-front-door.service']);
  }
});

test('front door step refuses a pipe and a role session', async () => {
  const m = frontDoorMachine();
  const p = m.fd();
  const go = (env, o) => START.main(['--migrate', '--apply', '--project', m.root, '--install', 'front-door'], { env, write: () => {}, apply: { sd: m.sd, live: [], home: m.home, cwd: m.base, applyDeps: { has: () => true, sdFetch: m.dirFake.fetch }, ...o } });
  assert.equal(await go(m.env, {}), 2, 'no terminal');
  assert.equal(await go(m.env, { isTty: (s) => s === process.stdin }), 2, 'output piped');
  for (const k of ['DELIVERY_ROLE', 'DELIVERY_ROLE_ID', 'DELIVERY_ROLE_DIR']) assert.equal(await go({ ...m.env, [k]: 'x' }, { isTty: () => true }), 2, k);
  assert.equal(await go(m.env, { isTty: () => true, cwd: m.dir('builder') }), 2, 'a role directory');
  // the writer refuses a role session itself, and its dry run writes nothing anywhere
  const inRole = HMS.installFrontDoor(m.root, {}, { env: { ...m.env, DELIVERY_ROLE: 'builder' }, home: m.home, exec: m.sd, has: () => true, cwd: m.dir('builder') });
  assert.equal(inRole.code, 1);
  assert.match(inRole.out, /install-front-door writes this machine's user units and runs from a shell outside any role session/);
  assert.equal(fs.existsSync(p.s.file) || fs.existsSync(p.s.dir), false);
  assert.deepEqual(m.writes, []);
});

test('hand-written listener is not edited', async () => {
  const m = frontDoorMachine();
  const units = path.join(m.home, '.config', 'systemd', 'user');
  fs.mkdirSync(units, { recursive: true });
  const file = path.join(units, 'claude-rc.service');
  fs.writeFileSync(file, '[Unit]\nDescription=Claude Code Remote Control listener (pc)\n\n[Service]\nWorkingDirectory=%h/workspaces\nExecStart=/opt/tools/bin/claude remote-control --name pc\n\n[Install]\nWantedBy=default.target\n');
  const before = bytes(file);
  const r = await m.front(['y', '']);
  assert.match(r.text, /left alone: claude-rc\.service \(a listener unit the plugin did not write; not edited, stopped or disabled\)/);
  assert.match(r.text, /changed: front door installed/);
  assert.deepEqual(bytes(file), before, 'its bytes');
  assert.ok(!m.calls.some((c) => /claude-rc/.test(c)), 'never enabled, disabled, stopped or started');
  assert.deepEqual(fs.readdirSync(units).sort(), ['claude-rc.service', 'delivery-front-door.service']);
});

test('undo leaves nothing behind', async () => {
  const m = frontDoorMachine();
  const p = m.fd();
  const unitsBefore = fs.existsSync(path.dirname(p.s.file)) ? fs.readdirSync(path.dirname(p.s.file)) : [];
  const r = await m.front(['yes', '']);
  assert.match(r.text, /changed: front door installed/);
  // the undo the step printed, run in order: systemctl through the fake, rm for real
  const printed = r.text.split('\n').filter((l) => l.startsWith('    undo: ')).map((l) => l.slice('    undo: '.length));
  assert.deepEqual(printed, FD.undo(p.s).map(FD.commandLine));
  for (const [cmd, args] of FD.undo(p.s)) {
    if (cmd === 'systemctl') m.sd(cmd, args);
    else fs.rmSync(args[args.length - 1], { recursive: args[0] === '-rf', force: true });
  }
  assert.equal(fs.existsSync(p.s.file), false, 'no unit file');
  assert.equal(fs.existsSync(p.s.dir), false, 'no directory');
  assert.deepEqual(fs.existsSync(path.dirname(p.s.file)) ? fs.readdirSync(path.dirname(p.s.file)) : [], unitsBefore);
  assert.deepEqual(m.writes.slice(-2), ['--user disable --now delivery-front-door.service', '--user daemon-reload']);
});

// ---- the owner's record in place of the typed yes (--owner-record) ----
// A fake verifyRecord stands for operator-records.js: it answers only for the store it was made for, as the real
// one does (a record id is unique within one store), and returns the chain shape verify returns.
const QUOTE = 'yes install the front door when ready';
function recordStore(m, { id = 'dec-chief-of-staff-000045', quote = QUOTE, host = 'pc', source = 'human', ok = true } = {}) {
  const store = path.join(m.base, 'home-store');
  fs.mkdirSync(path.join(store, '.delivery'), { recursive: true });
  const calls = [];
  const verifyRecord = (root, rid) => {
    calls.push([root, rid]);
    if (path.resolve(root) !== store || rid !== id) return { ok: false, code: 'not_found', error: `record ${rid} was not found`, chain: [] };
    if (!ok) return { ok: false, code: 'history_rewritten', error: 'records/chief-of-staff: history rewritten', chain: [] };
    return { ok: true, id, chain: [
      { id, kind: 'decision', by: { instance: 'chief-of-staff', role: 'chief-of-staff', host }, scope: { beads: [], labels: [], initiatives: [] }, statement: 'The owner approves installing the front door.', quote },
      { id: 'in-pc-000088', kind: 'input', source, text: quote },
    ] };
  };
  return { store, id, verifyRecord, calls };
}
// start.js main with no terminal at all: stdin and stdout are not TTYs (isTty false), as in the host manager's shell
// identity: the session that runs it, as lib/session-identity.js gives it (given in code; none by default)
async function onRecord(m, argv, { env = m.env, verifyRecord, cwd = m.base, identity } = {}) {
  let text = '';
  const { PassThrough } = require('stream');
  const stdout = new PassThrough(); stdout.on('data', (d) => { text += d; });
  const was = process.cwd();
  process.chdir(m.base);
  try {
    const code = await START.main(['--migrate', '--apply', '--project', m.root, '--install', 'front-door', ...argv], { env, write: (s) => { text += s; }, apply: { isTty: () => false, stdin: new PassThrough(), stdout, sd: m.sd, live: [], home: m.home, cwd, verifyRecord, ...(identity ? { identity } : {}), applyDeps: { has: () => true, sdFetch: m.dirFake.fetch } } });
    return { code, text };
  } finally { process.chdir(was); }
}

test('owner record: a verified record naming the front door installs it with no terminal, says so, and keeps the undo', async () => {
  const m = frontDoorMachine();
  const p = m.fd();
  const s = recordStore(m);
  const r = await onRecord(m, ['--owner-record', s.id, '--record-project', s.store], { verifyRecord: s.verifyRecord });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(s.calls, [[s.store, s.id]], 'read from the named store only');
  assert.match(r.text, /it will run: claude remote-control --name pc --spawn worktree --capacity 4/);
  assert.match(r.text, new RegExp(`Install the front door delivery-front-door\\.service on pc\\? yes, on the owner's record ${s.id} \\(${s.store.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\): the owner said "${QUOTE}"`));
  assert.match(r.text, new RegExp(`changed: front door installed \\(delivery-front-door\\.service\\) on the owner's record ${s.id}`));
  assert.ok(r.text.includes(`undo: rm -f ${p.s.file}`), r.text);
  assert.equal(fs.readFileSync(p.s.file, 'utf8'), p.body);
  assert.deepEqual(m.writes, ['--user daemon-reload', '--user enable --now delivery-front-door.service']);
});

test('owner record: the host manager\'s session may run it; any other role session is refused and nothing is written', async () => {
  const ok = frontDoorMachine();
  const s = recordStore(ok);
  const asRole = (role) => ({ kind: 'role', instance: role, roleId: role, projectRoot: ok.root, roleDir: path.join(ok.base, role) });
  const r = await onRecord(ok, ['--owner-record', s.id, '--record-project', s.store], { identity: asRole('host-manager'), verifyRecord: s.verifyRecord });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /changed: front door installed/);
  for (const role of ['builder', 'chief-of-staff', 'delivery-lead']) {
    const m = frontDoorMachine();
    const t = recordStore(m);
    const before = hashTree(m.base);
    const x = await onRecord(m, ['--owner-record', t.id, '--record-project', t.store], { identity: asRole(role), verifyRecord: t.verifyRecord });
    assert.equal(x.code, 2, role);
    assert.match(x.text, /run by the host manager or at a terminal outside any role session/);
    assert.deepEqual(t.calls, [], 'the record is not even read');
    assert.deepEqual(hashTree(m.base), before, role);
    assert.deepEqual(m.writes, []);
  }
  // 0.65.24, the break form: a builder's session whose command says DELIVERY_ROLE_ID=host-manager (DELIVERY_ROLE blank)
  // is still the builder's; so is one in no role session that names the host manager
  for (const [what, identity] of [['a builder\'s session', asRole('builder')], ['no session', { kind: 'none' }], ['a plain session', { kind: 'plain', pid: 7 }]]) {
    const m = frontDoorMachine();
    const t = recordStore(m);
    const before = hashTree(m.base);
    const x = await onRecord(m, ['--owner-record', t.id, '--record-project', t.store], { env: { ...m.env, DELIVERY_ROLE: '', DELIVERY_ROLE_ID: 'host-manager' }, identity, verifyRecord: t.verifyRecord });
    assert.equal(x.code, 2, `${what}: ${x.text}`);
    assert.match(x.text, /run by the host manager or at a terminal outside any role session/, what);
    assert.deepEqual(hashTree(m.base), before, what);
  }
  // the writer itself: on a record it lets the host manager's session through and still refuses another role
  const w = frontDoorMachine();
  const inRole = HMS.installFrontDoor(w.root, { ownerRecord: 'dec-x-1' }, { env: { ...w.env, DELIVERY_ROLE: 'builder' }, home: w.home, exec: w.sd, has: () => true, cwd: w.base });
  assert.equal(inRole.code, 1);
  assert.match(inRole.out, /installing the front door on the owner's record is the host manager's/);
});

test('owner record: one that does not verify, rests on no owner words, is in another store, or names no front door install installs nothing and says why', async () => {
  const cases = [
    [{ ok: false }, [], /the owner record is not taken, so nothing was applied: dec-chief-of-staff-000045 does not verify \(records\/chief-of-staff: history rewritten\)/],
    [{ source: 'agent' }, [], /rests on a agent message, not the owner's words/],
    [{ quote: 'yes restart the idle sessions' }, [], /names no step this run takes on a record \(it must name installing the front door\)/],
    [{ quote: 'the front door looks fine' }, [], /names no step this run takes on a record/],
    [{ quote: 'do not install the front door yet' }, [], /carries a negation/],
    [{}, ['wrong-store'], /dec-chief-of-staff-000045 does not verify \(record dec-chief-of-staff-000045 was not found\)/],
    [{}, ['no-store'], /name the project whose operator records hold it \(--record-project <root>\)/],
  ];
  for (const [rec, how, want] of cases) {
    const m = frontDoorMachine();
    const s = recordStore(m, rec);
    const other = path.join(m.base, 'plugin-store');
    fs.mkdirSync(path.join(other, '.delivery'), { recursive: true });
    const argv = ['--owner-record', s.id];
    // no store named and two projects: which store holds the id is not guessed
    if (how.includes('no-store')) argv.push('--project', other);
    else argv.push('--record-project', how.includes('wrong-store') ? other : s.store);
    const before = hashTree(m.base);
    const r = await onRecord(m, argv, { verifyRecord: s.verifyRecord });
    assert.equal(r.code, 2, `${JSON.stringify(rec)} ${how}: ${r.text}`);
    assert.match(r.text, want);
    assert.deepEqual(hashTree(m.base), before, 'nothing written');
    assert.deepEqual(m.writes, []);
  }
});

test('owner record: one made on another host does not install this host\'s front door, and it answers no other step', async () => {
  const m = frontDoorMachine();
  const s = recordStore(m, { host: 'laptop' });
  const r = await onRecord(m, ['--owner-record', s.id, '--record-project', s.store], { verifyRecord: s.verifyRecord });
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /Install the front door delivery-front-door\.service on pc\? no: the owner record dec-chief-of-staff-000045 was made on laptop, not pc/);
  assert.match(r.text, /not done: front door not installed/);
  assert.equal(fs.existsSync(m.fd().s.file), false);
  assert.deepEqual(m.writes, []);
  // an out-of-date role setting is a re-prepare step: on a record it is answered no, never asked
  const n = machine({ ids: ['builder'] });
  const t = recordStore(n);
  const rec = AP.ownerRecordFor(t.id, t.store, { verifyRecord: t.verifyRecord });
  assert.deepEqual(rec.steps, ['front-door']);
  const before = hashTree(n.base);
  const x = await n.run(() => { throw new Error('asked'); }, { ownerRecord: rec });
  assert.deepEqual(x.asked, [], 'no one is asked on a record');
  assert.match(x.text, /Re-prepare builder\? no: the owner record dec-chief-of-staff-000045 does not name this step; it is asked only at a terminal, on a typed yes/);
  assert.match(x.text, /not done: builder left as it was/);
  const after = hashTree(n.base);
  delete after[lockFile(n)];
  assert.deepEqual(after, before);
});

test('owner record: without it the typed yes is still the only answer, at a terminal, and the flags go only with --migrate --apply', async () => {
  const m = frontDoorMachine();
  const s = recordStore(m);
  // no record: a run with no terminal is refused as before, and the record is never read
  const r = await onRecord(m, [], { verifyRecord: s.verifyRecord });
  assert.equal(r.code, 2);
  assert.match(r.text, /needs a terminal for both input and output/);
  assert.deepEqual(s.calls, []);
  const yesRun = await frontDoorMachine().front(['y', '']);
  assert.match(yesRun.asked[0], /Install the front door delivery-front-door\.service on pc\? \[y\/N\]/);
  assert.match(yesRun.text, /changed: front door installed \(delivery-front-door\.service\)\n/);
  const out = [];
  assert.equal(await START.main(['--migrate', '--owner-record', s.id, '--project', m.root], { env: m.env, write: (x) => out.push(x) }), 2);
  assert.equal(await START.main(['--migrate', '--apply', '--record-project', s.store, '--project', m.root], { env: m.env, write: (x) => out.push(x) }), 2);
  assert.match(out.join(''), /--owner-record and --record-project go with --migrate --apply/);
  assert.match(out.join(''), /--record-project names where --owner-record is read/);
});

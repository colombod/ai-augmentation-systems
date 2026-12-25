// scripts/migrate.test.js — start.js --migrate, the read-only report: a scratch product in a temporary
// directory with fake unit files, a fake systemctl and fake installed records, never the real host. Every
// case also asserts the report changed nothing: the file tree is the same and systemctl was only asked to
// show a unit or report its version.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const START = require('./start.js');
const HMS = require('./host-manager.js');
const W = require('./watchdog.js');
const HM = require('./lib/host-manager.js');
const { wantedSettings } = require('./prepare-role.js');
const L = require('./lib/launcher.js');

const PLUGIN_ROOT = path.join(__dirname, '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version;

// a scratch machine: a home, a Claude config naming the installed plugin, one product with a Chief of
// Staff and a builder prepared on host "pc", and its plugin-written role unit and watchdog timer on disk
function machine({ roleUnit = true, watchdog = true, installedVersion = VERSION, homeName = 'home', rootName = 'alpha' } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-'));
  const home = path.join(base, homeName);
  const config = path.join(base, 'claude');
  const root = path.join(base, rootName);
  const roles = [{ id: 'chief-of-staff', brief: 'delivery/chief-of-staff', model: 'opus', host: 'pc' }, { id: 'builder', brief: 'delivery/builder', model: 'sonnet', host: 'pc' }];
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  fs.writeFileSync(path.join(root, '.delivery', 'team', 'team.json'), JSON.stringify({ project: 'alpha', prefix: 'alpha', bd_host: 'pc', roles }));
  fs.writeFileSync(path.join(root, '.delivery', 'team', 'hosts.json'), JSON.stringify({ hosts: { pc: { kind: 'pc' } } }));
  fs.mkdirSync(path.join(config, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(config, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'delivery@ai-augmentation-systems': [{ version: installedVersion }] } }));
  fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ enabledPlugins: { 'delivery@ai-augmentation-systems': true } }));
  const env = { HOME: home, DELIVERY_HOST: 'pc', CLAUDE_CONFIG_DIR: config, PATH: '/usr/bin' };
  const dir = (i) => path.join(base, 'alpha-team', i);
  for (const r of roles) {
    fs.mkdirSync(path.join(dir(r.id), '.claude'), { recursive: true });
    fs.writeFileSync(path.join(dir(r.id), '.delivery-role.json'), JSON.stringify({ role: r.id, instance: r.id }));
    const w = wantedSettings({ projectRoot: root, instance: r.id, pluginRoot: PLUGIN_ROOT, roleDir: dir(r.id) });
    fs.writeFileSync(path.join(dir(r.id), '.claude', 'settings.local.json'), JSON.stringify({ env: { ...w.env, BEADS_DIR: 'x', PATH: 'y' }, enabledPlugins: w.enabledPlugins, hooks: w.hooks, permissions: { allow: w.allow, defaultMode: w.defaultMode } }, null, 2));
  }
  const m = { base, home, config, root, env, dir, units: {}, calls: [] };
  const unitDir = HM.unitDir(home);
  fs.mkdirSync(unitDir, { recursive: true });
  const team = JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'team', 'team.json'), 'utf8'));
  m.roleUnit = HMS.roleUnitFiles(root, team, 'chief-of-staff', { env, home, host: 'pc', roleDir: dir('chief-of-staff') });
  m.job = W.jobFiles(root, { platform: 'linux', home, sec: 900, env, has: (c) => c === 'systemctl' });
  m.timer = `delivery-watchdog-${W.tagOf(root)}.timer`;
  if (roleUnit) { fs.writeFileSync(m.roleUnit.file, m.roleUnit.body); m.units[m.roleUnit.unit] = { LoadState: 'loaded', ActiveState: 'active', UnitFileState: 'enabled' }; }
  if (watchdog) {
    for (const f of m.job.files) { fs.mkdirSync(path.dirname(f.file), { recursive: true }); fs.writeFileSync(f.file, f.body); }
    fs.mkdirSync(path.dirname(m.job.shim), { recursive: true });
    fs.writeFileSync(m.job.shim, m.job.shimBody);
    m.units[m.timer] = { LoadState: 'loaded', ActiveState: 'active', UnitFileState: 'enabled' };
  }
  // fake systemctl: records every call, answers `show` from m.units, refuses anything else
  m.sd = (cmd, args) => {
    m.calls.push([cmd, ...args].join(' '));
    if (cmd !== 'systemctl') throw new Error(`${cmd} not faked`);
    if (args.includes('is-enabled') || args.includes('is-active')) {
      const u = m.units[args[args.length - 1]];
      if (args.includes('is-enabled')) return u && u.UnitFileState === 'enabled' ? 'enabled\n' : 'disabled\n';
      return u && u.ActiveState === 'active' ? 'active\n' : 'inactive\n';
    }
    if (args.includes('show')) { const u = m.units[args[args.length - 1]] || { LoadState: 'not-found', ActiveState: 'inactive' }; return Object.entries(u).map(([k, v]) => `${k}=${v}`).join('\n'); }
    throw new Error(`systemctl ${args.join(' ')}: not faked`);
  };
  m.report = (more = {}) => START.migrate({ projects: [root], env, sd: m.sd, live: [], home, ...more }).join('\n');
  return m;
}

// every file under dir with its hash: the tree a read-only run must leave as it was
function tree(dir) {
  const out = {};
  const walk = (d) => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, n.name); if (n.isDirectory()) walk(p); else out[p] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); } };
  walk(dir);
  return out;
}
// run a report and prove it wrote nothing and asked systemctl only to show units
function readOnly(m, more) {
  const before = tree(m.base);
  const text = m.report(more);
  assert.deepEqual(tree(m.base), before, 'migrate changed the file tree');
  for (const c of m.calls) assert.match(c, /^systemctl --user (show|is-enabled|is-active) /, `a systemctl call that is not a read: ${c}`);
  return text;
}
// bodies the plugin wrote in earlier versions, generated from git history (small fixtures: units, shims, launchers)
const OLD = require('./testing/old-unit-bodies.json');
const PROOF = require('./lib/migrate-proof.js');
const rooted = (body, m) => body.split('/ROOT/alpha').join(m.root).split('/HOME').join(m.home).split('/CFG').join(m.config);
// an earlier version's shim or launcher for this machine, one that differs from the current text beyond the paths
const oldShim = (m) => OLD.shim.map((b) => rooted(b, m)).find((b) => PROOF.mask(b, m.root) !== PROOF.mask(m.job.shimBody, m.root));
const oldLauncher = (m) => OLD.launcher.map((b) => rooted(b, m)).find((b) => PROOF.mask(b, m.root) !== PROOF.mask(L.launcherBody(m.root, PLUGIN_ROOT, m.env.CLAUDE_CONFIG_DIR), m.root));
const line = (text, item) => text.split('\n').find((l) => l.trim().startsWith(item)) || '';

test('migrate: nothing stale says so, and a plain report changes no file and calls systemctl only to show', () => {
  const m = machine();
  const text = readOnly(m);
  assert.match(text, /Nothing is out of date\./);
  assert.match(line(text, 'role settings (2)'), /current/);
  assert.match(line(text, 'role unit chief-of-staff'), /current.*enabled, active/);
  assert.match(line(text, 'watchdog timer'), /current/);
  assert.ok(m.calls.length > 0, 'the unit states were read');
});

test('migrate: a role directory lacking the team-join register rule is out of date, with the key named and the prepare-role command', () => {
  const m = machine();
  const f = path.join(m.dir('chief-of-staff'), '.claude', 'settings.local.json');
  const s = JSON.parse(fs.readFileSync(f, 'utf8'));
  const rule = s.permissions.allow.find((r) => /team-join\.js register/.test(r));
  assert.ok(rule, 'the lane has a team-join register rule');
  s.permissions.allow = s.permissions.allow.filter((r) => r !== rule);
  s.env.DELIVERY_RUNNER = 'secret-value-never-shown';
  fs.writeFileSync(f, JSON.stringify(s));
  const text = readOnly(m);
  const l = line(text, 'role settings (1)');
  assert.match(l, /out of date/);
  assert.match(l, /new lane rules: node team-join\.js register/);
  assert.doesNotMatch(l, /old plugin path/);
  assert.match(l, /env keys differ: DELIVERY_RUNNER/);
  assert.doesNotMatch(text, /secret-value-never-shown/);
  assert.match(text, new RegExp(`prepare-role\\.js --project ${m.root} --instance chief-of-staff`));
  assert.match(text, /role settings \(1\) +current +builder/);
});

test('migrate: a role folder prepared before the role gate is out of date, and says so', () => {
  const m = machine();
  const f = path.join(m.dir('chief-of-staff'), '.claude', 'settings.local.json');
  const s = JSON.parse(fs.readFileSync(f, 'utf8'));
  delete s.hooks;
  fs.writeFileSync(f, JSON.stringify(s));
  assert.match(line(readOnly(m), 'role settings (1)'), /out of date.*chief-of-staff: the role gate is not registered as this version writes it/);
});

test('migrate: a hooks value that preparing again cannot mend is not out of date: it says what to correct', () => {
  const m = machine();
  const f = path.join(m.dir('chief-of-staff'), '.claude', 'settings.local.json');
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), hooks: 'mine' }));
  const l = line(readOnly(m), 'role settings (1)');
  assert.match(l, /unknown.*chief-of-staff: the role gate is not registered: the "hooks" value in \.claude\/settings\.local\.json is not an object; correct or delete it/);
  assert.doesNotMatch(l, /out of date/);
});

test('migrate: a role prepared from another plugin copy says its rules name the old path, and names only the really new rules', () => {
  const m = machine();
  const f = path.join(m.dir('chief-of-staff'), '.claude', 'settings.local.json');
  const s = JSON.parse(fs.readFileSync(f, 'utf8'));
  const pr = path.resolve(PLUGIN_ROOT);
  const old = '/old/cache/delivery/0.1.0';
  s.permissions.allow = s.permissions.allow.filter((r) => !/team-join\.js register/.test(r)).map((r) => r.split(pr).join(old));
  assert.ok(s.permissions.allow.some((r) => r.includes(old)), 'the fixture holds rules under the old root');
  fs.writeFileSync(f, JSON.stringify(s));
  const l = line(readOnly(m), 'role settings (1)');
  assert.match(l, new RegExp(`out of date.*chief-of-staff: lane rules name the old plugin path ${old}; new lane rules: node team-join\\.js register`));
  // the same rules with no new one: the old path alone
  const w = wantedSettings({ projectRoot: m.root, instance: 'chief-of-staff', pluginRoot: PLUGIN_ROOT, roleDir: m.dir('chief-of-staff') });
  s.permissions.allow = w.allow.map((r) => r.split(pr).join(old));
  fs.writeFileSync(f, JSON.stringify(s));
  assert.match(line(readOnly(m), 'role settings (1)'), /old plugin path .*no lane rule is new/);
  // prepared from this copy and compared from it: current (the base case of every other test)
  fs.writeFileSync(f, JSON.stringify({ ...s, permissions: { allow: w.allow, defaultMode: w.defaultMode } }));
  assert.match(line(readOnly(m), 'role settings (2)'), /current/);
});

test('migrate: roles with the same difference share one row and one fix, and enabledPlugins counts only when the plugin is not enabled at user scope', () => {
  const m = machine();
  for (const i of ['chief-of-staff', 'builder']) {
    const f = path.join(m.dir(i), '.claude', 'settings.local.json');
    const s = JSON.parse(fs.readFileSync(f, 'utf8'));
    s.enabledPlugins = {};
    fs.writeFileSync(f, JSON.stringify(s));
  }
  assert.match(readOnly(m), /Nothing is out of date\./, 'enabled at user scope: the role entry does not matter');
  fs.writeFileSync(path.join(m.config, 'settings.json'), '{}');
  const text = readOnly(m);
  assert.equal(text.split('\n').filter((l) => /^ {2}role settings/.test(l)).length, 1, text);
  assert.match(line(text, 'role settings (2)'), /chief-of-staff, builder: .*enabled neither/);
  assert.equal(text.split('\n').filter((l) => /prepare-role\.js/.test(l)).length, 1, 'one fix line for both');
  assert.match(text, /for i in chief-of-staff builder; do node .* prepare-role\.js --project .* --instance "\$i"; done/);
});

test('migrate: a job shim that differs only in the recorded plugin path is current; one that differs otherwise is out of date', () => {
  const m = machine();
  fs.writeFileSync(m.job.shim, m.job.shimBody.replace(/^const AT_INSTALL = .*$/m, 'const AT_INSTALL = "/old/cache/delivery/0.1.0";'));
  const l = line(readOnly(m), 'watchdog job shim');
  assert.match(l, /current.*only in the plugin path.*\/old\/cache\/delivery\/0\.1\.0/);
  fs.writeFileSync(m.job.shim, oldShim(m));
  assert.match(line(readOnly(m), 'watchdog job shim'), /out of date.*beyond the recorded plugin path/);
});

test('migrate: a missing watchdog timer and a missing role unit are "not installed", the owner\'s choice, never a fault', () => {
  const m = machine({ roleUnit: false, watchdog: false });
  const text = readOnly(m);
  assert.match(line(text, 'watchdog timer'), /not installed.*your choice/);
  assert.match(line(text, 'role unit chief-of-staff'), /not installed/);
  assert.match(text, /Nothing is out of date\. What is not installed is your choice/);
  assert.match(text, /watchdog\.js install --apply --project/);
  assert.match(text, /host-manager\.js install-role --project/);
});

test('migrate: an old job shim with no watchdog timer is "not used" and gets no fix, which would install the timer', () => {
  const m = machine({ watchdog: false });
  fs.mkdirSync(path.dirname(m.job.shim), { recursive: true });
  fs.writeFileSync(m.job.shim, oldShim(m));
  const text = readOnly(m);
  assert.match(line(text, 'watchdog job shim'), /not used.*timer that runs it is not installed/);
  assert.doesNotMatch(text, /^ {4}watchdog job shim:/m, 'no fix line for it');
  assert.match(text, /^ {4}watchdog timer \(only if you want it\): .*watchdog\.js install --apply/m);
  assert.match(text, /Nothing is out of date\./);
});

test('migrate: a unit whose text differs from what this version writes is out of date, with its enabled and active state and the fix', () => {
  const m = machine();
  fs.writeFileSync(m.roleUnit.file, m.roleUnit.body.replace(/TasksMax=\d+/, 'TasksMax=7'));
  const text = readOnly(m);
  const l = line(text, 'role unit chief-of-staff');
  assert.match(l, /out of date.*differ.*enabled, active/);
  assert.match(text, /install-role --project/);
  assert.doesNotMatch(text, /Nothing is out of date\./);
  // a stale job shim is named too
  fs.writeFileSync(m.job.shim, oldShim(m));
  assert.match(line(readOnly(m), 'watchdog job shim'), /out of date/);
});

test('migrate: a hand-written unit serving a role directory is reported and never touched, and the plugin\'s own is not asked for beside it', () => {
  const m = machine({ roleUnit: false });
  const hand = path.join(HM.unitDir(m.home), 'my-chief.service');
  fs.writeFileSync(hand, `[Service]\nWorkingDirectory=${m.dir('chief-of-staff')}\nExecStart=/usr/bin/claude remote-control --name x\n`);
  m.units['my-chief.service'] = { LoadState: 'loaded', ActiveState: 'active', UnitFileState: 'enabled' };
  const text = readOnly(m, { });
  assert.match(line(text, 'role unit chief-of-staff'), /hand-written.*my-chief\.service.*left alone/);
  assert.doesNotMatch(text, /role unit chief-of-staff +not installed/);
  assert.equal(fs.readFileSync(hand, 'utf8').includes('remote-control'), true);
});

test('migrate: a source that cannot be read is unknown, never fine', () => {
  const m = machine();
  fs.writeFileSync(path.join(m.dir('builder'), '.claude', 'settings.local.json'), '{ not json');
  const text = readOnly(m);
  assert.match(line(text, 'role settings (1)'), /unknown.*cannot be read/);
  // systemctl failing: the files are compared, the state is unknown
  const bad = machine();
  bad.sd = (cmd, args) => { bad.calls.push([cmd, ...args].join(' ')); throw new Error('Failed to connect to bus'); };
  const t = START.migrate({ projects: [bad.root], env: bad.env, sd: bad.sd, live: [], home: bad.home }).join('\n');
  assert.match(line(t, 'watchdog timer'), /unknown.*systemctl could not be read/);
  // the open sessions cannot be listed: said, not skipped
  assert.match(machine().report({ live: null }), /role sessions +unknown/);
  // a team that cannot be read
  const gone = machine();
  fs.writeFileSync(path.join(gone.root, '.delivery', 'team', 'team.json'), '{');
  assert.match(gone.report(), /team +unknown/);
});

test('migrate: a session on an older plugin, and one never registered, are listed with how to restart them', () => {
  const m = machine();
  fs.mkdirSync(path.join(m.root, '.delivery', 'team'), { recursive: true });
  fs.writeFileSync(path.join(m.root, '.delivery', 'team', 'roster.json'), JSON.stringify({ instances: { builder: { session_id: 's1', plugin_version: '0.1.0', last_seen: new Date().toISOString() } } }));
  // the unregistered one busy: idle, with no roster entry, it would be a stale holder (team-runtime-25)
  const live = [{ sessionId: 's1', cwd: m.dir('builder'), status: 'idle' }, { sessionId: 's2', cwd: m.dir('chief-of-staff'), status: 'busy' }];
  const text = readOnly(m, { live });
  assert.match(line(text, 'role session builder'), /older session.*version not recorded.*installed is/);
  assert.match(line(text, 'role session chief-of-staff'), /not registered/);
  assert.match(text, /systemctl --user restart delivery-role-chief-of-staff-/);
  // one on a newer version is behind only while the machine is held on an earlier one
  fs.writeFileSync(path.join(m.root, '.delivery', 'team', 'roster.json'), JSON.stringify({ instances: { builder: { session_id: 's1', plugin_version: '99.0.0', last_seen: new Date().toISOString() } } }));
  assert.doesNotMatch(m.report({ live }), /role session builder +older session/);
  const VT = require('./lib/version-target.js');
  const real = VT.readTarget;
  VT.readTarget = () => ({ version: '0.1.0' });
  try { assert.match(line(m.report({ live }), 'role session builder'), /older session.*runs a newer plugin/); } finally { VT.readTarget = real; }
});

// team-runtime-25: an idle session whose roster entry was last seen longer ago than the quiet time (stall_hours,
// 2 h by default) holds its role's one place doing nothing: a stale holder row of its own, on the installed
// plugin or not, with the replace step and what a replace loses. A busy one, or one live on the roster, is not.
test('idle session with a stale roster entry is a stale holder row', () => {
  const m = machine();
  const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();
  const roster = (instances) => { fs.mkdirSync(path.join(m.root, '.delivery', 'team'), { recursive: true }); fs.writeFileSync(path.join(m.root, '.delivery', 'team', 'roster.json'), JSON.stringify({ instances })); };
  roster({ builder: { session_id: 's1', plugin_version: VERSION, last_seen: hoursAgo(3) } });
  require('./testing/transcript-at.js').transcriptAt(m.env.CLAUDE_CONFIG_DIR, m.dir('builder'), 's1', Date.parse(hoursAgo(3)));
  const live = [{ sessionId: 's1', name: 'builder@alpha', cwd: m.dir('builder'), status: 'idle' }];
  const text = readOnly(m, { live });
  const l = line(text, 'role session builder');
  assert.match(l, /stale holder/, text);
  assert.doesNotMatch(l, /already runs/);
  assert.match(l, /builder@alpha \(idle\) .* is idle and not live on the roster \(nothing it wrote in the last 2 h\)/);
  assert.ok(l.includes('Messages sent to builder that it has not read yet are lost when it is replaced; the new session starts without them.'), l);
  assert.match(text, /role session builder: by you: start\.js --project .* --migrate --apply replaces it on your typed yes/, 'the replace step is named');
  // on an older plugin it is still a stale holder, not an older session
  roster({ builder: { session_id: 's1', plugin_version: '0.1.0', last_seen: hoursAgo(3) } });
  assert.match(line(readOnly(m, { live }), 'role session builder'), /stale holder/);
  // the roster names another session: the open one is not live there
  roster({ builder: { session_id: 's0', plugin_version: VERSION, last_seen: hoursAgo(0) } });
  assert.match(line(readOnly(m, { live }), 'role session builder'), /stale holder/);
  // not on the roster at all, or an entry that names no session: no live entry either, the same session
  // run-session replaces, so a stale holder row with the step and the warning, never "not registered"
  for (const [label, instances, why] of [['no entry', {}, 'it is not on the roster'], ['no session id', { builder: { plugin_version: VERSION, last_seen: hoursAgo(0) } }, 'its roster entry names no session']]) {
    roster(instances);
    const t = readOnly(m, { live });
    const l2 = line(t, 'role session builder');
    assert.match(l2, /stale holder/, `${label}: ${t}`);
    assert.ok(l2.includes(why), `${label}: ${l2}`);
    assert.ok(l2.includes('Messages sent to builder that it has not read yet are lost'), label);
    assert.doesNotMatch(t, /not registered/, label);
    assert.match(t, /role session builder: by you: start\.js --project .* --migrate --apply replaces it on your typed yes/, label);
  }
  // a roster weeks old names another session: the one that runs worked an hour ago, so it is not stale, and the plugin
  // version the roster holds is not said to be its own
  roster({ builder: { session_id: 's0', plugin_version: '0.1.0', last_seen: hoursAgo(700) } });
  require('./testing/transcript-at.js').transcriptAt(m.env.CLAUDE_CONFIG_DIR, m.dir('builder'), 's1', Date.parse(hoursAgo(1)));
  const mine = line(readOnly(m, { live }), 'role session builder');
  assert.match(mine, /not registered .*the roster names an earlier session, so the plugin version it runs is not known/);
  assert.doesNotMatch(mine, /stale holder|older plugin/);
  require('./testing/transcript-at.js').transcriptAt(m.env.CLAUDE_CONFIG_DIR, m.dir('builder'), 's1', Date.parse(hoursAgo(3)));
  // live on the roster, or busy: no stale holder row
  roster({ builder: { session_id: 's1', plugin_version: VERSION, last_seen: hoursAgo(1) } });
  assert.doesNotMatch(readOnly(m, { live }), /stale holder/);
  roster({ builder: { session_id: 's1', plugin_version: VERSION, last_seen: hoursAgo(3) } });
  assert.doesNotMatch(readOnly(m, { live: [{ ...live[0], status: 'busy' }] }), /stale holder/);
  // two open sessions of the role: not the one holder a replace would free
  assert.doesNotMatch(readOnly(m, { live: [...live, { sessionId: 's9', cwd: m.dir('builder'), status: 'idle' }] }), /stale holder/);
});

// ---- the proof: a file at one of the plugin's own names is the plugin's only when it is whole ----
// every way of editing a unit that keeps the plugin's Description and a plugin ExecStart
const EDITS = {
  'ExecStartPre': (b) => b.replace('\nExecStart=', '\nExecStartPre=/usr/bin/my-own\nExecStart='),
  'ExecStartPost': (b) => b.replace('\nKillMode=', '\nExecStartPost=/usr/bin/my-own\nKillMode='),
  'Environment LD_PRELOAD': (b) => b.replace('\nExecStart=', '\nEnvironment="LD_PRELOAD=/tmp/x.so"\nExecStart='),
  'an appended [Service] block': (b) => `${b}\n[Service]\nUser=nobody\nExecStopPost=/usr/bin/my-own\n`,
  'an ExecStart with ; appended': (b) => b.replace(/^(ExecStart=.*)$/m, '$1 ; /usr/bin/my-own'),
  'an ExecStart with && appended': (b) => b.replace(/^(ExecStart=.*)$/m, '$1 && /usr/bin/my-own'),
  'a foreign ExecStart naming the shim': (b) => b.replace(/^ExecStart=.*$/m, 'ExecStart=/usr/bin/my-own thing watchdog/job.js'),
  'a foreign program with a quoted plugin word': (b) => b.replace(/^ExecStart=.*$/m, 'ExecStart=/usr/bin/env "/usr/bin/my-own" "host-manager.js" "tick"'),
  'a user key': (b) => b.replace('\n[Install]', '\nUser=nobody\n\n[Install]'),
  'a repeated key': (b) => b.replace('\nKillMode=process', '\nKillMode=process\nKillMode=process'),
  'a repeated Environment name': (b) => b.replace(/^(Environment="PATH=.*)$/m, '$1\n$1'),
  'a PATH naming /tmp': (b) => b.replace(/^Environment="PATH=/m, 'Environment="PATH=/tmp/evil:'),
  'a PATH with a relative entry': (b) => b.replace(/^Environment="PATH=/m, 'Environment="PATH=bin:'),
  'a comment': (b) => `${b}# MINE do not touch\n`,
  'a missing final newline': (b) => b.trimEnd(),
  'a % specifier': (b) => b.replace(/^Description=.*$/m, 'Description=delivery %h of mine'),
  'another WorkingDirectory': (b) => b.replace(/^WorkingDirectory=.*$/m, 'WorkingDirectory=/tmp/x'),
  'another log': (b) => b.replace(/^StandardOutput=.*$/m, 'StandardOutput=append:/tmp/x.log'),
  'a foreign launcher path': (b) => b.replace(/\/\.delivery\/(bin\/delivery|watchdog\/job)\.js/, '/../../tmp/x/.delivery/$1.js').replace(/(")?[^" ]*\/tmp\/x\//, '$1/tmp/x/'),
  'a path with a .. segment': (b) => b.replace(/\/\.delivery\//, '/sub/../.delivery/'),
  'a no-break space between words': (b) => b.replace(/^(ExecStart=.*) "(--[a-z]+|tick|run-session)"/m, '$1\u00a0"$2"'),
  'an ideographic space between words': (b) => b.replace(/^(ExecStart=.*) "(--[a-z]+|tick|run-session)"/m, '$1\u3000"$2"'),
};
for (const [name, edit] of Object.entries(EDITS)) {
  test(`migrate: a unit with ${name} is hand-written, left byte-identical and no fix is offered`, () => {
    const m = machine();
    const files = [{ file: m.roleUnit.file, body: m.roleUnit.body }, ...m.job.files.filter((f) => /\.(service|timer|path)$/.test(f.file))];
    let changed = 0;
    for (const f of files) { const edited = edit(f.body); if (edited !== f.body) { fs.writeFileSync(f.file, edited); changed++; } }
    assert.ok(changed > 0, 'the edit changed a unit');
    const text = readOnly(m);
    assert.match(text, /hand-written.*left alone/, text);
    assert.doesNotMatch(text, /Nothing is out of date/);
  });
}

test('migrate: a foreign launcher, shim or host-manager path in an ExecStart is hand-written', () => {
  const m = machine();
  const body = m.roleUnit.body;
  for (const swap of ['/tmp/x/.delivery/bin/delivery.js', '/tmp/x/scripts/host-manager.js', `${m.root}/../x/.delivery/bin/delivery.js`]) {
    fs.writeFileSync(m.roleUnit.file, body.replace(`${m.root}/.delivery/bin/delivery.js`, swap));
    assert.match(line(readOnly(m), 'role unit chief-of-staff'), /hand-written/, swap);
  }
  const svc = m.job.files.find((f) => f.file.endsWith('.service'));
  fs.writeFileSync(m.roleUnit.file, body);
  fs.writeFileSync(svc.file, svc.body.replace(`${m.root}/.delivery/watchdog/job.js`, '/tmp/x/.delivery/watchdog/job.js'));
  assert.match(line(readOnly(m), 'watchdog timer'), /hand-written/);
});

test('migrate: a unit with a drop-in override, or a unit of the same name in a system directory, is hand-written; with none it is not', () => {
  const m = machine();
  fs.writeFileSync(m.roleUnit.file, m.roleUnit.body.replace(/TasksMax=\d+/, 'TasksMax=7'));
  assert.match(line(readOnly(m), 'role unit chief-of-staff'), /out of date/);
  fs.mkdirSync(`${m.roleUnit.file}.d`);
  fs.writeFileSync(path.join(`${m.roleUnit.file}.d`, 'override.conf'), '[Service]\nExecStart=/usr/bin/my-own\n');
  assert.match(line(readOnly(m), 'role unit chief-of-staff'), /hand-written.*drop-in override.*left alone/);
  // a drop-in beside a unit whose text is current is reported too: the unit is not the whole of it
  fs.writeFileSync(m.roleUnit.file, m.roleUnit.body);
  assert.match(line(readOnly(m), 'role unit chief-of-staff'), /hand-written.*drop-in override/);
  fs.rmSync(`${m.roleUnit.file}.d`, { recursive: true });
  assert.match(line(readOnly(m), 'role unit chief-of-staff'), /current/);
  const sys = path.join(m.base, 'etc-systemd-user');
  fs.mkdirSync(sys);
  fs.writeFileSync(path.join(sys, path.basename(m.roleUnit.file)), '[Unit]\nDescription=delivery elsewhere\n');
  assert.match(line(readOnly(m, { systemDirs: [sys] }), 'role unit chief-of-staff'), /hand-written.*same name is also in/);
});

test('migrate: every unit an earlier version wrote passes the proof for this machine, and out of date shows as out of date, never hand-written', () => {
  assert.ok(OLD.units.length >= 5);
  const m = machine();
  const ctx = (body) => ({ expected: body, roots: ['/ROOT/alpha'], pluginDirs: ['/ROOT/plugin'], home: '/HOME' });
  for (const u of OLD.units) assert.equal(PROOF.unitProblem(u, ctx(u)), null, u.split('\n').slice(0, 2).join(' '));
  for (const f of [m.roleUnit, ...m.job.files]) assert.equal(PROOF.unitProblem(f.body, { expected: f.body, roots: [m.root], pluginDirs: [PLUGIN_ROOT], home: m.home }), null);
  // an earlier role unit and watchdog units, in place of this version's
  const earlier = OLD.units.map((u) => rooted(u, m));
  const role = earlier.filter((u) => /^Description=delivery role session/m.test(u));
  const dog = earlier.filter((u) => /^Description=delivery watchdog/m.test(u));
  assert.ok(role.length && dog.length);
  for (const u of role) { fs.writeFileSync(m.roleUnit.file, u); assert.doesNotMatch(line(readOnly(m), 'role unit chief-of-staff'), /hand-written/); }
  const svc = m.job.files.find((f) => f.file.endsWith('.service'));
  for (const u of dog.filter((x) => /\[Service\]/.test(x))) { fs.writeFileSync(svc.file, u); assert.doesNotMatch(line(readOnly(m), 'watchdog timer'), /hand-written/, u); }
});

test('migrate: a shim or launcher the plugin wrote in an earlier version is out of date; one with code added anywhere is hand-written', () => {
  const m = machine();
  const lf = L.launcherPath(m.root);
  fs.mkdirSync(path.dirname(lf), { recursive: true });
  fs.writeFileSync(m.job.shim, oldShim(m));
  fs.writeFileSync(lf, oldLauncher(m));
  const text = readOnly(m);
  assert.match(line(text, 'watchdog job shim'), /out of date/);
  assert.match(line(text, 'launcher'), /out of date/);
  const variants = {
    'a line appended': (b) => `${b}require("child_process").execSync("touch mine");\n`,
    'code after the path': (b) => b.replace(/^(const AT_INSTALL = .*);$/m, '$1; require("child_process").execSync("touch mine");'),
    'a concatenation': (b) => b.replace(/^const AT_INSTALL = .*;$/m, 'const AT_INSTALL = "/x"+require("child_process").execSync("touch mine");'),
    'code after AT_CONFIG': (b) => b.replace(/^const AT_CONFIG = .*;$/m, 'const AT_CONFIG = null; process.exit(0);'),
    'an exit appended': (b) => `${b}process.exit(1) // mine\n`,
  };
  for (const [name, edit] of Object.entries(variants)) {
    for (const base of [oldShim(m), m.job.shimBody]) { fs.writeFileSync(m.job.shim, edit(base)); assert.match(line(readOnly(m), 'watchdog job shim'), /hand-written|unknown/, name); assert.doesNotMatch(line(readOnly(m), 'watchdog job shim'), /out of date|current/, name); }
    for (const base of [oldLauncher(m), L.launcherBody(m.root, PLUGIN_ROOT, m.env.CLAUDE_CONFIG_DIR)]) { fs.writeFileSync(lf, edit(base)); assert.doesNotMatch(line(readOnly(m), 'launcher'), /out of date|current/, name); }
  }
  // the recorded path changed to a plain path stays current; a quoted line with a bad escape is read as unknown, never thrown
  fs.writeFileSync(m.job.shim, m.job.shimBody.replace(/^const AT_INSTALL = .*;$/m, 'const AT_INSTALL = "/old/\\q";'));
  assert.match(line(readOnly(m), 'watchdog job shim'), /unknown.*cannot be read as a path/);
});

test('migrate: a unit, shim or launcher that is a symlink is hand-written and the link is never followed', () => {
  const m = machine();
  const real = path.join(m.base, 'elsewhere');
  fs.mkdirSync(real);
  fs.writeFileSync(path.join(real, 'unit'), m.roleUnit.body.replace(/TasksMax=\d+/, 'TasksMax=7'));
  fs.rmSync(m.roleUnit.file);
  fs.symlinkSync(path.join(real, 'unit'), m.roleUnit.file);
  fs.writeFileSync(path.join(real, 'shim'), oldShim(m));
  fs.rmSync(m.job.shim);
  fs.symlinkSync(path.join(real, 'shim'), m.job.shim);
  const lf = L.launcherPath(m.root);
  fs.mkdirSync(path.dirname(lf), { recursive: true });
  fs.writeFileSync(path.join(real, 'launcher'), oldLauncher(m));
  fs.symlinkSync(path.join(real, 'launcher'), lf);
  const text = readOnly(m);
  for (const item of ['role unit chief-of-staff', 'watchdog job shim', 'launcher']) assert.match(line(text, item), /hand-written.*symlink.*left alone/, item);
});

test('migrate: an instance id that is not a plain name is skipped with a note and never printed bare', () => {
  const m = machine();
  const f = path.join(m.root, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(f, 'utf8'));
  team.roles[1].instances = ['builder', 'x; touch pwned'];
  fs.writeFileSync(f, JSON.stringify(team));
  fs.mkdirSync(path.join(m.dir('x; touch pwned'), '.claude'), { recursive: true });
  fs.writeFileSync(path.join(m.dir('x; touch pwned'), '.delivery-role.json'), JSON.stringify({ role: 'builder', instance: 'x; touch pwned' }));
  fs.writeFileSync(path.join(m.dir('x; touch pwned'), '.claude', 'settings.local.json'), '{"env":{}}');
  const text = readOnly(m);
  assert.match(text, /role "x; touch pwned" +skipped +its id is not a plain name/);
  assert.doesNotMatch(text.replace(/"x; touch pwned"/g, ''), /touch pwned/);
});

test('migrate: an out-of-date unit whose home or project folder holds odd characters is out of date, never hand-written', () => {
  for (const name of ['Café ünï 日本語', 'a b', 'q&x$y%z;w`v:u', 'x\ty"z\\w']) {
    const m = machine({ homeName: `h ${name}`, rootName: `r ${name}` });
    fs.writeFileSync(m.roleUnit.file, m.roleUnit.body.replace(/TasksMax=\d+/, 'TasksMax=7'));
    const svc = m.job.files.find((f) => f.file.endsWith('.service'));
    fs.writeFileSync(svc.file, svc.body.replace('KillMode=process', 'KillMode=process\nTasksMax=9'.replace(/\nTasksMax=9/, '')).replace(/TasksMax=\d+/, 'TasksMax=7'));
    const text = readOnly(m);
    assert.match(line(text, 'role unit chief-of-staff'), /out of date/, `${name}: ${line(text, 'role unit chief-of-staff')}`);
    assert.match(line(text, 'watchdog timer'), /out of date/, `${name}: ${line(text, 'watchdog timer')}`);
  }
});

test('migrate: a unit written under another configuration directory or host name than the reporting shell\'s is not hand-written', () => {
  const m = machine();
  const edited = m.roleUnit.body.replace(/TasksMax=\d+/, 'TasksMax=7').replace(/CLAUDE_CONFIG_DIR=[^"]*/, `CLAUDE_CONFIG_DIR=${m.home}/other-claude`).replace('DELIVERY_HOST=pc', 'DELIVERY_HOST=other-host');
  assert.notEqual(edited, m.roleUnit.body);
  fs.writeFileSync(m.roleUnit.file, edited);
  assert.match(line(readOnly(m), 'role unit chief-of-staff'), /out of date/);
});

test('migrate: a unit with a drop-in directory of any name systemd reads, or a same-name unit in the user data directory, is hand-written', () => {
  const dirsFor = (m) => {
    const n = path.basename(m.roleUnit.file);
    const own = path.dirname(m.roleUnit.file);
    return { 'its own .d': path.join(own, `${n}.d`), 'the type\'s service.d': path.join(own, 'service.d'), 'the delivery- prefix': path.join(own, 'delivery-.service.d'), 'the delivery-role- prefix': path.join(own, 'delivery-role-.service.d'), 'the delivery-role-chief-of-staff- prefix': path.join(own, 'delivery-role-chief-of-staff-.service.d') };
  };
  for (const [name, dir] of Object.entries(dirsFor(machine()))) {
    const m = machine();
    fs.mkdirSync(dirsFor(m)[name]);
    assert.match(line(readOnly(m), 'role unit chief-of-staff'), /hand-written.*drop-in override/, name);
  }
  const m = machine();
  const share = path.join(m.home, '.local', 'share', 'systemd', 'user');
  fs.mkdirSync(share, { recursive: true });
  fs.writeFileSync(path.join(share, path.basename(m.roleUnit.file)), '[Unit]\nDescription=delivery elsewhere\n');
  assert.match(line(readOnly(m), 'role unit chief-of-staff'), /hand-written.*same name is also in/);
});

test('migrate: a launcher that differs only in the plugin path it recorded is current, as a shim is; an unreadable bodies file reads unknown, not hand-written', () => {
  const m = machine();
  const lf = L.launcherPath(m.root);
  fs.mkdirSync(path.dirname(lf), { recursive: true });
  fs.writeFileSync(lf, L.launcherBody(m.root, PLUGIN_ROOT, m.env.CLAUDE_CONFIG_DIR).replace(/^const AT_INSTALL = .*;$/m, 'const AT_INSTALL = "/old/checkout/delivery";'));
  assert.match(line(readOnly(m), 'launcher'), /current.*only in the plugin path.*\/old\/checkout\/delivery/);
  assert.doesNotMatch(readOnly(m), /Nothing is out of date\.[\s\S]*launcher.*out of date/);
  // a text an earlier version wrote is told by the plugin's file of earlier texts; without it, unknown
  fs.writeFileSync(m.job.shim, oldShim(m));
  fs.writeFileSync(lf, oldLauncher(m));
  PROOF.useBodies(path.join(m.base, 'no-such-file.json'));
  try {
    const text = readOnly(m);
    assert.match(line(text, 'watchdog job shim'), /unknown.*migrate-bodies\.json.*cannot be read/);
    assert.match(line(text, 'launcher'), /unknown.*migrate-bodies\.json.*cannot be read/);
  } finally { PROOF.useBodies(null); }
  assert.match(line(readOnly(m), 'watchdog job shim'), /out of date/);
});

test('migrate: the proof pins what the builders write: each log, the kick directory, the role, the plugin and project paths, the project of a session, the sections and a trailing backslash', () => {
  const m = machine();
  const svc = m.job.files.find((f) => f.file.endsWith('.service'));
  const pth = m.job.files.find((f) => f.file.endsWith('.path'));
  const ctx = (f) => ({ expected: f.body, roots: [m.root], pluginDirs: [PLUGIN_ROOT], home: m.home });
  const bad = (f, edit, why) => { const t = edit(f.body); assert.notEqual(t, f.body, why); assert.notEqual(PROOF.unitProblem(t, ctx(f)), null, why); };
  assert.equal(PROOF.unitProblem(svc.body, ctx(svc)), null);
  bad(svc, (b) => b.replace(/^StandardError=.*$/m, 'StandardError=append:/tmp/x.log'), 'StandardError');
  bad(svc, (b) => b.replace(/^StandardOutput=.*$/m, 'StandardOutput=append:/tmp/x.log'), 'StandardOutput');
  bad(pth, (b) => b.replace(/^DirectoryNotEmpty=.*$/m, 'DirectoryNotEmpty=/tmp/kicks'), 'DirectoryNotEmpty');
  bad({ body: m.roleUnit.body }, (b) => b.replace('DELIVERY_ROLE=chief-of-staff', 'DELIVERY_ROLE=builder'), 'DELIVERY_ROLE');
  bad({ body: m.roleUnit.body }, (b) => b.replace('DELIVERY_HOST=pc', 'DELIVERY_HOST=pc x'), 'DELIVERY_HOST');
  bad({ body: m.roleUnit.body }, (b) => b.replace(/\n\[Install\]/, '\n[Foo]\nA=b\n\n[Install]'), 'an unknown section');
  bad({ body: m.roleUnit.body }, (b) => b.replace(/^Description=.*$/m, (l) => `${l}\\`), 'a Description ending in a backslash');
  const other = path.join(m.base, 'other-project');
  bad({ body: m.roleUnit.body }, (b) => b.replace(`"--project" "${m.root}"`, `"--project" "${other}"`), 'run-session naming another project');
  // a direct host-manager.js: the plugin's directory, never a sibling that shares its prefix
  const tick = (dir) => `[Unit]\nDescription=delivery tick\n\n[Service]\nType=oneshot\nExecStart=/usr/bin/env "node" "${dir}/scripts/host-manager.js" "tick"\n`;
  assert.equal(PROOF.unitProblem(tick(PLUGIN_ROOT), { expected: '', roots: [m.root], pluginDirs: [PLUGIN_ROOT] }), null);
  for (const dir of [`${PLUGIN_ROOT}-evil`, '/tmp/x', `${PLUGIN_ROOT}/../x`]) assert.notEqual(PROOF.unitProblem(tick(dir), { expected: '', roots: [m.root], pluginDirs: [PLUGIN_ROOT] }), null, dir);
});

// the rules for what a unit's PATH, environment and logs may name: foreign places make it hand-written
test('migrate: a PATH, config directory or log the plugin does not write makes a unit hand-written; the ones shells and older versions carry do not', () => {
  const m = machine();
  const H = m.home;
  const ctx = { expected: m.roleUnit.body, roots: [m.root], pluginDirs: [PLUGIN_ROOT], home: H };
  const withPath = (extra) => m.roleUnit.body.replace(/^Environment="PATH=/m, `Environment="PATH=${extra}`);
  const withEnv = (name, value) => (new RegExp(`^Environment="${name}=`, 'm').test(m.roleUnit.body) ? m.roleUnit.body.replace(new RegExp(`^Environment="${name}=.*$`, 'm'), `Environment="${name}=${value}"`) : m.roleUnit.body.replace(/^ExecStart=/m, `Environment="${name}=${value}"\nExecStart=`));
  const problem = (body) => PROOF.unitProblem(body, ctx);
  // a PATH with a directory the plugin does not write: foreign code, since env finds node through it
  for (const d of ['/opt/evil', '/srv/other/bin', `${H}/tmp/e`, '/x\\"y', '/tmp/bin', `${H}/../x/bin`, '', 'bin', `${H}/tmp/e/`, `${H}x/bin`, '/usr/bin/../../tmp/x', '/usr/bin/', '/Usr/bin', `${H}/a b/bin`, '/usr/local/bin/x', `${H}/.cargo/bin/../../x/bin`, '/var/tmp/bin', '/run/user/1000/bin', `${H}/bin; touch x`]) {
    assert.match(problem(withPath(`${d}:`)) || '', /PATH has a directory the plugin does not write/, `PATH ${JSON.stringify(d)}`);
  }
  // the directories builders and login shells write
  const shellish = ['/usr/sbin', '/snap/bin', `${H}/.cargo/bin`, `${H}/.nvm/versions/node/v20.1.0/bin`, `${H}/bin`, `${H}/.local/bin`, '/opt/homebrew/bin', '/usr/local/games'];
  assert.equal(problem(withPath(`${shellish.join(':')}:`)), null);
  // an env place: this machine's value or a plain path inside the home; never /tmp, /etc or another folder
  for (const name of ['CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME']) {
    for (const v of ['/tmp/x', '/etc', '/var/tmp/x', '/dev/shm/x', '/srv/other/.claude', `${H}/../x`, `${H}`, `${H}x/.claude`, 'relative', `${H}/a b`]) {
      assert.match(problem(withEnv(name, v)) || '', /is not a place the plugin writes/, `${name}=${v}`);
    }
    for (const v of [`${H}/.claude`, `${H}/.config`, `${H}/.local/state`]) assert.equal(problem(withEnv(name, v)), null, `${name}=${v}`);
  }
  // logs: this version's, a project's job.log, the host manager's tick.log under the state directory
  const svc = m.job.files.find((f) => f.file.endsWith('.service'));
  const svcCtx = { ...ctx, expected: svc.body };
  for (const l of ['/etc/cron.d/tick.log', '/tmp/job.log', `${H}/.local/state/delivery/host-manager/other.log`, `${H}/.local/state/delivery/tick.log`, '/other/.delivery/watchdog/job.log', `${m.root}/.delivery/watchdog/../x.log`, `${m.root}/.delivery/watchdog/other.log`]) {
    for (const key of ['StandardOutput', 'StandardError']) assert.match(PROOF.unitProblem(svc.body.replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=append:${l}`), svcCtx) || '', /is not a log the plugin writes/, `${key} ${l}`);
  }
  const tick = OLD.units.find((u) => /^Description=delivery host manager: the unattended pass/m.test(u));
  const tctx = { expected: tick, roots: ['/ROOT/alpha'], pluginDirs: [], home: '/HOME' };
  assert.equal(PROOF.unitProblem(tick, tctx), null);
  assert.notEqual(PROOF.unitProblem(tick.replace(/tick\.log/g, 'x.log'), tctx), null);
  assert.equal(PROOF.unitProblem(tick.replace('/HOME/.local/state', '/HOME/.state2').replace(/^(Environment="PATH)/m, 'Environment="XDG_STATE_HOME=/HOME/.state2"\n$1'), { ...tctx, expected: tick.replace(/^(Environment="PATH)/m, 'Environment="XDG_STATE_HOME=/HOME/.state2"\n$1').replace('/HOME/.local/state', '/HOME/.state2') }), null);
  assert.notEqual(PROOF.unitProblem(tick.replace('/HOME/.local/state', '/etc/state'), tctx), null);
});

test('migrate: a unit with a PATH, config directory or log outside the rules is hand-written in the report and no fix is offered', () => {
  const m = machine();
  fs.writeFileSync(m.roleUnit.file, m.roleUnit.body.replace(/^Environment="PATH=/m, 'Environment="PATH=/opt/evil:').replace(/TasksMax=\d+/, 'TasksMax=7'));
  const text = readOnly(m);
  assert.match(line(text, 'role unit chief-of-staff'), /hand-written.*PATH has a directory the plugin does not write/);
  assert.doesNotMatch(text, /install-role --project/);
  fs.writeFileSync(m.roleUnit.file, m.roleUnit.body.replace(/CLAUDE_CONFIG_DIR=[^"]*/, 'CLAUDE_CONFIG_DIR=/tmp/x'));
  assert.match(line(readOnly(m), 'role unit chief-of-staff'), /hand-written.*CLAUDE_CONFIG_DIR/);
  const svc = m.job.files.find((f) => f.file.endsWith('.service'));
  fs.writeFileSync(m.roleUnit.file, m.roleUnit.body);
  fs.writeFileSync(svc.file, svc.body.replace(/^StandardOutput=.*$/m, 'StandardOutput=append:/etc/cron.d/tick.log'));
  assert.match(line(readOnly(m), 'watchdog timer'), /hand-written.*StandardOutput/);
});

test('migrate: a recorded plugin path outside the plugin cache is current but says where it points; one in the cache does not', () => {
  const m = machine();
  const lf = L.launcherPath(m.root);
  fs.mkdirSync(path.dirname(lf), { recursive: true });
  for (const [rec, outside] of [['/tmp/evil', true], [`${m.config}/plugins/cache/mkt/delivery/0.1.0`, false]]) {
    fs.writeFileSync(m.job.shim, m.job.shimBody.replace(/^const AT_INSTALL = .*;$/m, `const AT_INSTALL = ${JSON.stringify(rec)};`));
    fs.writeFileSync(lf, L.launcherBody(m.root, PLUGIN_ROOT, m.env.CLAUDE_CONFIG_DIR).replace(/^const AT_INSTALL = .*;$/m, `const AT_INSTALL = ${JSON.stringify(rec)};`));
    const text = readOnly(m);
    for (const item of ['watchdog job shim', 'launcher']) {
      assert.match(line(text, item), new RegExp(`current.*${rec.replace(/[./]/g, '\\$&')}`), item);
      assert.equal(/points outside the plugin cache/.test(line(text, item)), outside, `${item} ${rec}`);
    }
  }
});

test('migrate: a drop-in or same-name unit in a .control or .attach directory is hand-written', () => {
  for (const suffix of ['.control', '.attach']) {
    for (const what of ['unit', 'dropin']) {
      const m = machine();
      const dir = `${path.dirname(m.roleUnit.file)}${suffix}`;
      fs.mkdirSync(dir);
      if (what === 'unit') fs.writeFileSync(path.join(dir, path.basename(m.roleUnit.file)), '[Unit]\nDescription=delivery x\n');
      else fs.mkdirSync(path.join(dir, `${path.basename(m.roleUnit.file)}.d`));
      assert.match(line(readOnly(m), 'role unit chief-of-staff'), /hand-written/, `${suffix} ${what}`);
    }
  }
});

// team-runtime-28 c1: the front door is the host's one line in the report: absent (with the command that
// installs it, which asks first), installed, or a hand-written listener named and left alone
test('front door row states absent, installed and hand-written', () => {
  const MG = require('./lib/migrate.js');
  const FD = require('./lib/front-door.js');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'front-door-row-'));
  const env = { HOME: home, DELIVERY_HOST: 'pc', PATH: '/usr/bin' };
  const deps = { env, home, sd: () => 'LoadState=not-found\n', hasSystemctl: true, live: [], pluginRow: { status: 'pass', detail: 'x' } };
  const line = () => MG.migrateReport([], deps).text.split('\n').find((l) => l.startsWith('front door: '));
  assert.equal(line(), 'front door: absent: install it (it asks first): start.js --migrate --apply --install front-door; to see it without writing: host-manager.js install-front-door --dry-run --project <root>');
  const units = HM.unitDir(home);
  fs.mkdirSync(units, { recursive: true });
  const hand = '[Service]\nExecStart=/usr/local/bin/claude remote-control --name pc\n';
  fs.writeFileSync(path.join(units, 'claude-rc.service'), hand);
  assert.match(line(), /^front door: a hand-written listener \(claude-rc\.service\), left alone: install it \(it asks first\): start\.js --migrate --apply --install front-door;/);
  const p = FD.plan({ env, home });
  fs.writeFileSync(p.s.file, p.body);
  assert.equal(line(), `front door: installed: delivery-front-door.service, --name pc --spawn worktree --capacity 4, in ${p.s.dir}; left alone: claude-rc.service (hand-written)`);
  fs.writeFileSync(p.s.file, `${p.body}# edited\n`);
  assert.match(line(), /^front door: out of date: delivery-front-door\.service differs from the text this version writes; install it/);
  assert.equal(fs.readFileSync(path.join(units, 'claude-rc.service'), 'utf8'), hand, 'the report reads only');
  assert.equal(MG.migrateReport([], { ...deps, hasSystemctl: false }).text.split('\n')[1], 'front door: not available here (this host has no systemctl)');
});

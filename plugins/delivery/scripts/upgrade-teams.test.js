require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const FP = require('./testing/fake-procs.js');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const U = require('./upgrade-teams.js');
const V = require('./versions.js');
const TV = require('./lib/team-versions.js');
const { host } = require('./testing/versions-fixture.js');
const { writeInstalls, writeMarketplace } = require('./testing/installs.js');

// a fake `claude`: records every argv with its folder; `plugin marketplace update` refreshes the catalog to `next`;
// `plugin install|update` records the folder at the catalog's version, unless the folder is in `fail`
function fakeClaude(h, { next = null, fail = new Set(), marketplaceFails = false } = {}) {
  const calls = [];
  const run = (bin, argv, opts) => {
    calls.push({ bin, argv, cwd: opts && opts.cwd });
    if (argv[1] === 'marketplace') { if (marketplaceFails) return { status: 1, stderr: 'network down' }; if (next) writeMarketplace(h.config, next); return { status: 0 }; }
    if (fail.has(opts.cwd)) return { status: 1 };
    if (argv[1] === 'uninstall') { writeInstalls(h.config, [opts.cwd], null); return { status: 0 }; }
    const rel = JSON.parse(fs.readFileSync(path.join(h.config, 'plugins', 'marketplaces', 'ai-augmentation-systems', '.claude-plugin', 'marketplace.json'), 'utf8')).plugins[0].version;
    writeInstalls(h.config, [opts.cwd], rel);
    return { status: 0 };
  };
  return { run, calls, installs: () => calls.filter((c) => c.argv[1] !== 'marketplace') };
}
const cosEnv = (h) => ({ DELIVERY_ROLE: 'chief-of-staff', DELIVERY_ROLE_ID: 'chief-of-staff', DELIVERY_PROJECT_ROOT: h.acme.root, DELIVERY_ROLE_DIR: h.acme.dirs['chief-of-staff'] });
const who = (h) => ({ root: h.acme.root, roleId: 'chief-of-staff', instance: 'chief-of-staff', roleDir: h.acme.dirs['chief-of-staff'] });
function go(h, argv, fc, extra = {}) {
  const prepared = [];
  const prepare = (installPath) => ({ pluginRoot: installPath, prepareRole: (o) => { h.prepared(path.join(o.teamDir, o.instance), path.basename(o.pluginRoot)); prepared.push({ instance: o.instance, root: o.projectRoot, teamDir: o.teamDir, pluginRoot: o.pluginRoot, refresh: o.refresh }); } });
  const r = U.main(argv, { env: cosEnv(h), cwd: h.acme.dirs['chief-of-staff'], who: who(h), config: h.config, run: fc.run, bin: 'fakeclaude', home: h.base, live: [], prepare, rootDeps: h.rootDeps, ...extra });
  return { ...r, prepared };
}
const read = (h) => V.main([], { who: who(h), config: h.config, live: [], rootDeps: h.rootDeps, env: {} });

test('upgrade-teams: a mixed host converges on the release; a folder with no install is installed, an older one updated, a current one left', () => {
  const h = host({ released: '0.65.18', versions: { 'acme/builder': '0.65.17', 'garden/product-manager': null } });
  assert.equal(read(h).code, 1);
  const fc = fakeClaude(h, { next: '0.65.19' });
  const r = go(h, [], fc);
  assert.equal(r.code, 0, r.out);
  assert.equal(read(h).code, 0, read(h).out);
  const byDir = (d) => fc.installs().filter((c) => c.cwd === d).map((c) => c.argv[1]);
  assert.deepEqual(byDir(h.acme.dirs.builder), ['update']);
  assert.deepEqual(byDir(h.garden.dirs['product-manager']), ['install']);
  // every other folder was on 0.65.18 and the release is 0.65.19: updated too
  assert.deepEqual(byDir(h.acme.dirs['chief-of-staff']), ['update']);
  // the marketplace is refreshed first
  assert.deepEqual(fc.calls[0].argv, ['plugin', 'marketplace', 'update', 'ai-augmentation-systems']);
  // each folder was prepared again for the new version, from its own install, as a refresh
  assert.equal(r.prepared.length, h.all.length);
  assert.ok(r.prepared.every((p) => p.refresh === true && /0\.65\.19$/.test(p.pluginRoot)));
  assert.deepEqual(r.prepared.map((p) => p.instance).sort(), ['builder', 'builder', 'chief-of-staff', 'product-manager']);
});

test('upgrade-teams: every folder on the host gets the role gate, one already on the release and prepared before it too', () => {
  const RH = require('./lib/role-hook.js');
  const h = host({ released: '0.65.19' });
  const settings = (d) => { try { return JSON.parse(fs.readFileSync(path.join(d, '.claude', 'settings.local.json'), 'utf8')); } catch (err) { return {}; } };
  assert.ok(h.all.every((d) => !settings(d).hooks));
  // a manifest prepare-role takes: the fixture's hosts, and each project's own roles
  for (const p of [h.acme, h.garden]) {
    const dir = path.join(p.root, '.delivery', 'team');
    const own = JSON.parse(fs.readFileSync(path.join(dir, 'team.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, 'team.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(__dirname, 'testing', 'manifest', 'team.json'), 'utf8')), ...own }));
    fs.copyFileSync(path.join(__dirname, 'testing', 'manifest', 'hosts.json'), path.join(dir, 'hosts.json'));
    // prepare-role clones the project into the folder
    for (const argv of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'team']]) require('child_process').execFileSync('git', argv, { cwd: p.root, env: { ...process.env, ...require('./testing/seated-team.js').GIT_ENV } });
  }
  const root = path.join(__dirname, '..');
  const r = go(h, [], fakeClaude(h), { prepare: () => ({ pluginRoot: root, prepareRole: require('./prepare-role.js').prepareRole }) });
  for (const p of [h.acme, h.garden]) for (const d of Object.values(p.dirs)) assert.deepEqual(settings(d).hooks, RH.entries(p.root, path.basename(d)), `${d}: ${r.out}`);
});

test('upgrade-teams: every plugin command it runs is for one folder, with --scope local and no other scope; the caller\'s own folder goes last', () => {
  const h = host({ released: '0.65.17' });
  const fc = fakeClaude(h, { next: '0.65.19' });
  assert.equal(go(h, ['--all-products'], fc).code, 0);
  const inst = fc.installs();
  assert.equal(inst.length, h.all.length);
  for (const c of inst) {
    assert.equal(c.bin, 'fakeclaude');
    assert.deepEqual(c.argv, ['plugin', c.argv[1], 'delivery@ai-augmentation-systems', '--scope', 'local']);
    assert.ok(['install', 'update'].includes(c.argv[1]));
    assert.ok(h.all.includes(c.cwd), c.cwd);
    assert.equal(c.argv.filter((a) => /^(user|project|managed)$/.test(a)).length, 0);
  }
  assert.equal(inst[inst.length - 1].cwd, h.acme.dirs['chief-of-staff'], 'the caller\'s own folder is last');
  // nothing it ran names a scope but local, and the marketplace refresh is the only other call
  assert.deepEqual(fc.calls.filter((c) => !inst.includes(c)).map((c) => c.argv), [['plugin', 'marketplace', 'update', 'ai-augmentation-systems']]);
});

test('upgrade-teams: running it again changes no install and exits 0 (idempotent)', () => {
  const h = host({ released: '0.65.18', versions: { 'acme/builder': '0.65.14' } });
  const first = fakeClaude(h, { next: '0.65.19' });
  assert.equal(go(h, [], first).code, 0);
  const again = fakeClaude(h);
  const r = go(h, [], again);
  assert.equal(r.code, 0, r.out);
  assert.equal(again.installs().length, 0, 'no install or update is run when every folder is on the release');
  assert.equal(read(h).code, 0);
  assert.match(r.out, /already on 0\.65\.19/);
});

test('upgrade-teams: one folder failing leaves exit 1, names that folder, converges the others, and the version read keeps failing until it is fixed', () => {
  const h = host({ released: '0.65.18' });
  const bad = h.garden.dirs.builder;
  const fc = fakeClaude(h, { next: '0.65.19', fail: new Set([bad]) });
  const r = go(h, [], fc);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /NOT upgraded: 1 failed/);
  assert.match(r.out, /garden\/builder: plugin-local\.js update exited 1/);
  assert.doesNotMatch(r.out.split('NOT upgraded')[1], /acme/);
  const v = read(h);
  assert.equal(v.code, 1);
  assert.match(v.out, /garden\/builder: installed 0\.65\.18, the host is on 0\.65\.19/);
  // fixed: the next run converges it and exits 0
  const ok = go(h, [], fakeClaude(h));
  assert.equal(ok.code, 0, ok.out);
  assert.equal(read(h).code, 0);
});

test('upgrade-teams: a failed marketplace refresh, an unreadable release, or a failed prepare is a failure that names itself and changes no install', () => {
  const h = host({ released: '0.65.18' });
  const fc = fakeClaude(h, { marketplaceFails: true });
  const r = go(h, [], fc);
  assert.equal(r.code, 1);
  assert.match(r.out, /marketplace was not refreshed: .*network down/);
  assert.equal(fc.installs().length, 0);
  const h2 = host({ released: '0.65.18' });
  const fc2 = fakeClaude(h2, { next: '0.65.19' });
  const r2 = go(h2, [], fc2, { prepare: () => { throw new Error('no scripts/prepare-role.js in the install'); } });
  assert.equal(r2.code, 1);
  assert.match(r2.out, /prepare-role failed: no scripts\/prepare-role\.js/);
});

test('upgrade-teams: --dry-run runs nothing; an unserved --project is refused', () => {
  const h = host({ released: '0.65.18', versions: { 'acme/builder': '0.65.17' } });
  const fc = fakeClaude(h, { next: '0.65.19' });
  const r = go(h, ['--dry-run'], fc);
  assert.equal(r.code, 0);
  assert.equal(fc.calls.length, 0);
  assert.match(r.out, /acme\/builder: would update 0\.65\.18 \(now 0\.65\.17\)|acme\/builder: would update/);
  const other = path.join(h.base, 'elsewhere');
  fs.mkdirSync(path.join(other, '.delivery', 'team'), { recursive: true });
  fs.writeFileSync(path.join(other, '.delivery', 'team', 'team.json'), JSON.stringify({ project: 'e', prefix: 'e', roles: [{ id: 'chief-of-staff', brief: 'delivery/chief-of-staff', host: 'pc', model: 'opus' }] }));
  const r2 = go(h, ['--project', other], fc);
  assert.equal(r2.code, 1);
  assert.match(r2.out, /is not a product .* serves/);
  assert.equal(fc.calls.length, 0);
});

test('upgrade-teams: the host manager reaches any product on the host; a Chief of Staff only its own and the ones it serves', () => {
  const h = host({ released: '0.65.18' });
  const hm = { ...who(h), roleId: 'host-manager', instance: 'host-manager' };
  const other = path.join(h.base, 'elsewhere');
  fs.mkdirSync(path.join(other, '.delivery', 'team'), { recursive: true });
  fs.writeFileSync(path.join(other, '.delivery', 'team', 'team.json'), JSON.stringify({ project: 'elsewhere', prefix: 'e', roles: [{ id: 'chief-of-staff', brief: 'delivery/chief-of-staff', host: 'pc', model: 'opus' }] }));
  const od = path.join(h.base, 'elsewhere-team', 'chief-of-staff');
  fs.mkdirSync(od, { recursive: true });
  fs.writeFileSync(path.join(od, '.delivery-role.json'), JSON.stringify({ instance: 'chief-of-staff', role: 'chief-of-staff', project_root: other }));
  writeInstalls(h.config, [od], '0.65.13');
  const deps = { ...h.rootDeps, roots: [...h.rootDeps.roots, other] };
  const fc = fakeClaude(h, { next: '0.65.19' });
  const r = go(h, ['--all-products'], fc, { who: hm, rootDeps: deps, env: { ...cosEnv(h), DELIVERY_ROLE: 'host-manager', DELIVERY_ROLE_ID: 'host-manager', HOME: h.base, XDG_CONFIG_HOME: path.join(h.base, 'xdg') } });
  // the host's team list is what plugin-local reads for the host manager: it names no project here, so the product
  // that is neither its own nor served is refused by plugin-local.js, and is named as a failure
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /elsewhere\/chief-of-staff: plugin-local\.js (install|update) exited 2/);
  assert.ok(!fc.installs().some((c) => c.cwd === od));
  // once the host's list names it, the host manager upgrades it
  fs.mkdirSync(path.join(h.base, 'xdg', 'delivery'), { recursive: true });
  fs.writeFileSync(path.join(h.base, 'xdg', 'delivery', 'host-teams.json'), JSON.stringify({ teams: [other] }));
  const fc2 = fakeClaude(h);
  const r2 = go(h, ['--all-products'], fc2, { who: hm, rootDeps: deps, env: { ...cosEnv(h), DELIVERY_ROLE: 'host-manager', DELIVERY_ROLE_ID: 'host-manager', HOME: h.base, XDG_CONFIG_HOME: path.join(h.base, 'xdg') } });
  assert.equal(r2.code, 0, r2.out);
  assert.ok(fc2.installs().some((c) => c.cwd === od && c.argv[1] === 'update'));
});

test('upgrade-teams (0.65.24): a paused product still gets the restart pass; what it restarts is said as done under the pause, what it holds is said with the pass\'s reason', () => {
  const h = host({ released: '0.65.18' });
  const fc = fakeClaude(h, { next: '0.65.19' });
  const live = [
    { sessionId: 'b1', cwd: h.acme.dirs.builder, status: 'idle', pid: 2 },
    { sessionId: 'p1', cwd: h.garden.dirs['product-manager'], status: 'idle', pid: 3 },
  ];
  const calls = [];
  const held = 'the owner has paused the work; it is not served by the plugin\'s own unit, and a restart outside one stops its Remote Control server and starts a new one, so it waits for the pause to lift';
  const revive = (root, team, o) => {
    calls.push({ root, only: o.restartOnly });
    if (root === h.acme.root) return { restarted: { builder: { unit: 'delivery-role-builder-x.service' } }, a: { restart: true, stale: [] } };
    return { restarted: {}, a: { restart: true, stale: [{ instance: 'product-manager', stale: { held } }] } };
  };
  const r = go(h, [], fc, { live, revive, reviveDeps: { loadedOf: () => '0.65.18', pausedOf: () => true } });
  assert.deepEqual(calls.map((c) => [path.basename(c.root), c.only]), [['acme', ['builder']], ['garden', ['product-manager']]], 'the pause no longer skips the restart pass');
  assert.match(r.out, /acme\/builder: restarted onto 0\.65\.19 \(under the owner's pause: it was running and idle, and the restart starts no work\)/);
  assert.match(r.out, /garden\/product-manager: restarts when idle: the owner has paused the work; it is not served by the plugin's own unit/);
  assert.doesNotMatch(r.out, /restarts when idle: not restarted/);
});

test('upgrade-teams: an idle session on an old version is restarted; a busy one is listed as restarts when idle (exit 3); the caller\'s own is never restarted and its one command is printed', () => {
  const h = host({ released: '0.65.18' });
  const fc = fakeClaude(h, { next: '0.65.19' });
  const live = [
    { sessionId: 'c1', cwd: h.acme.dirs['chief-of-staff'], status: 'idle', pid: 1 },
    { sessionId: 'b1', cwd: h.acme.dirs.builder, status: 'idle', pid: 2 },
    { sessionId: 'p1', cwd: h.garden.dirs['product-manager'], status: 'busy', pid: 3 },
  ];
  const restartCalls = [];
  const revive = (root, team, o) => {
    restartCalls.push({ root, only: o.restartOnly, installed: o.installed, start: o.start });
    return { restarted: Object.fromEntries(o.restartOnly.map((i) => [i, i === 'builder' && root === h.acme.root ? { pid: 77 } : { why: 'it is busy; it is restarted only when idle between turns' }])) };
  };
  const r = go(h, [], fc, { live, revive, reviveDeps: { loadedOf: () => '0.65.18', unitOf: (d) => (d === h.acme.dirs['chief-of-staff'] ? 'delivery-role-chief-of-staff-x.service' : null) } });
  assert.equal(r.code, 3, r.out);
  assert.deepEqual(restartCalls.map((c) => [path.basename(c.root), c.only]), [['acme', ['builder']], ['garden', ['product-manager']]]);
  assert.ok(restartCalls.every((c) => c.installed === '0.65.19' && c.start === true));
  assert.ok(!restartCalls.some((c) => c.only.includes('chief-of-staff')), 'the caller\'s own session is never asked to restart');
  assert.match(r.out, /acme\/builder: restarted onto 0\.65\.19/);
  assert.match(r.out, /garden\/product-manager: restarts when idle: it is busy/);
  assert.match(r.out, /acme\/chief-of-staff: this session loaded 0\.65\.18; it is not restarted here/);
  assert.match(r.out, /It is restarted last, when it is idle, by: systemctl --user restart delivery-role-chief-of-staff-x\.service/);
  assert.match(r.out, /Every role folder is on 0\.65\.19\. 2 sessions still run an older one/);
});

test('upgrade-teams: a prepare that did not record the new version leaves the version read failing, naming the folder', () => {
  const h = host({ released: '0.65.18' });
  const fc = fakeClaude(h, { next: '0.65.19' });
  const prepare = (installPath) => ({ pluginRoot: installPath, prepareRole: () => { /* does nothing: the marker stays as it was */ } });
  const r = go(h, [], fc, { prepare });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /did not record 0\.65\.19/);
  const after = read(h);
  assert.equal(after.code, 1, after.out);
  assert.match(after.out, /prepared with 0\.65\.18/);
});

test('upgrade-teams: it runs from outside any role session in a role folder, and says so; the whole host is the default', () => {
  const h = host({ released: '0.65.18' });
  const fc = fakeClaude(h, { next: '0.65.19' });
  const cwd = h.garden.dirs.builder;
  const prepare = (installPath) => ({ pluginRoot: installPath, prepareRole: (o) => h.prepared(path.join(o.teamDir, o.instance), path.basename(o.pluginRoot)) });
  const r = U.main([], { env: {}, cwd, who: { root: h.garden.root, roleId: null, instance: null, roleDir: null }, config: h.config, run: fc.run, bin: 'fakeclaude', home: h.base, live: [], prepare, rootDeps: h.rootDeps });
  assert.match(r.out, /outside a role session/);
  assert.equal(r.code, 0, r.out);
  assert.equal(V.main([], { who: who(h), config: h.config, live: [], rootDeps: h.rootDeps, env: {} }).code, 0);
});

test('upgrade-teams: a session served by a unit that is still on an old version is told with the exact restart command', () => {
  const h = host({ released: '0.65.18' });
  const fc = fakeClaude(h, { next: '0.65.19' });
  const live = [{ sessionId: 'b1', cwd: h.acme.dirs.builder, status: 'busy', pid: 2 }];
  const revive = () => ({ restarted: { builder: { why: 'it is busy; it is restarted only when idle between turns' } } });
  const r = go(h, [], fc, { live, revive, reviveDeps: { loadedOf: () => '0.65.18', unitOf: (d) => (d === h.acme.dirs.builder ? 'delivery-acme-builder.service' : null) } });
  assert.match(r.out, /systemctl --user restart delivery-acme-builder\.service/);
  assert.notEqual(r.code, 0);
});

test('upgrade-teams: a project folder is updated through the same local-scope path, with no prepare-role for it', () => {
  const h = host({ released: '0.65.18' });
  const rec = JSON.parse(fs.readFileSync(path.join(h.config, 'plugins', 'installed_plugins.json'), 'utf8'));
  rec.plugins['delivery@ai-augmentation-systems'].push({ scope: 'local', projectPath: h.acme.root, version: '0.65.17', installPath: '/cache/0.65.17', lastUpdated: 'x' });
  fs.writeFileSync(path.join(h.config, 'plugins', 'installed_plugins.json'), JSON.stringify(rec));
  assert.equal(read(h).code, 1);
  const fc = fakeClaude(h, { next: '0.65.19' });
  const r = go(h, [], fc);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(fc.installs().filter((c) => c.cwd === h.acme.root).map((c) => c.argv), [['plugin', 'update', 'delivery@ai-augmentation-systems', '--scope', 'local']]);
  assert.ok(!r.prepared.some((p) => p.instance === '(project folder)'), 'no prepare-role for a project folder');
  assert.match(r.out, /acme\/\(project folder\): updated 0\.65\.19/);
  assert.equal(read(h).code, 0, read(h).out);
});

test('upgrade-teams: a prepare that leaves no version in the marker says the installed copy did not record it', () => {
  const h = host({ released: '0.65.18' });
  const fc = fakeClaude(h, { next: '0.65.19' });
  const r = go(h, [], fc, { prepare: (installPath) => ({ pluginRoot: installPath, prepareRole: () => {} }) });
  assert.equal(r.code, 1);
  assert.match(r.out, /the installed copy at \S+ did not record 0\.65\.19 \(it recorded 0\.65\.18\): an old copy of the same version\?/);
});

// a product this Chief of Staff neither is nor serves, with prepared role folders on an older version
function elsewhere(h, version) {
  const root = path.join(h.base, 'elsewhere');
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  fs.writeFileSync(path.join(root, '.delivery', 'team', 'team.json'), JSON.stringify({ project: 'elsewhere', prefix: 'e', roles: [{ id: 'builder', brief: 'delivery/builder', host: 'pc', model: 'sonnet' }] }));
  const dir = path.join(h.base, 'elsewhere-team', 'builder');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.delivery-role.json'), JSON.stringify({ instance: 'builder', role: 'builder', project_root: root, prepared_with: version }));
  const rec = JSON.parse(fs.readFileSync(path.join(h.config, 'plugins', 'installed_plugins.json'), 'utf8'));
  rec.plugins['delivery@ai-augmentation-systems'].push({ scope: 'local', projectPath: dir, version, installPath: `/cache/${version}`, lastUpdated: 'x' });
  fs.writeFileSync(path.join(h.config, 'plugins', 'installed_plugins.json'), JSON.stringify(rec));
  return { root, dir };
}

test('upgrade-teams: from a Chief of Staff it acts on its own project and the products it serves, names the others as left (exit 3, not 1); the host-manager and outside runs act on everything', () => {
  const h = host({ released: '0.65.18' });
  const e = elsewhere(h, '0.65.17');
  const fc = fakeClaude(h, { next: '0.65.19' });
  const r = go(h, [], fc);
  assert.equal(r.code, 3, r.out);
  assert.match(r.out, /elsewhere: 1 folder not on 0\.65\.19: left to that product's own Chief of Staff or the watchdog's host run/);
  assert.match(r.out, /1 other product is left to that product's own Chief of Staff or the watchdog's host run \(exit 3, not a failure\): elsewhere/);
  assert.doesNotMatch(r.out, /NOT upgraded/);
  assert.ok(!fc.installs().some((c) => c.cwd === e.dir), 'nothing was run in the other product\'s folder');
  assert.ok(fc.installs().some((c) => c.cwd === h.acme.dirs.builder) && fc.installs().some((c) => c.cwd === h.garden.dirs.builder));
  // outside a role session the same host is upgraded whole
  const prepare = (installPath) => ({ pluginRoot: installPath, prepareRole: (o) => h.prepared(path.join(o.teamDir, o.instance), path.basename(o.pluginRoot)) });
  const out = U.main([], { env: {}, cwd: h.base, who: { root: null, roleId: null, instance: null, roleDir: null }, config: h.config, run: fc.run, bin: 'fakeclaude', home: h.base, live: [], prepare, rootDeps: h.rootDeps });
  assert.equal(out.code, 0, out.out);
  assert.ok(fc.installs().some((c) => c.cwd === e.dir));
});

// Third review of 0.65.22: "outside any role session" was read from the command's environment, so a role session
// that blanked DELIVERY_ROLE and DELIVERY_PROJECT_ROOT on the command line upgraded the whole host. Which session
// runs the command is read from the processes above it (lib/session-identity.js).
test('upgrade-teams: a role session with every role variable blank on the command line is still that role session, not a run from outside', () => {
  const { inSession, noSession, tree, claude } = require('./testing/fake-procs.js');
  const blank = { DELIVERY_ROLE: '', DELIVERY_ROLE_ID: '', DELIVERY_ROLE_DIR: '', DELIVERY_PROJECT_ROOT: '' };
  const start = () => { const h = host({ released: '0.65.18' }); return { h, e: elsewhere(h, '0.65.17'), fc: fakeClaude(h, { next: '0.65.19' }) }; };
  const run = ({ h, fc }, procs, { cwd = h.base, env = blank } = {}) => {
    const prepare = (installPath) => ({ pluginRoot: installPath, prepareRole: (o) => h.prepared(path.join(o.teamDir, o.instance), path.basename(o.pluginRoot)) });
    return U.main([], { env, cwd, procs, config: h.config, run: fc.run, bin: 'fakeclaude', home: h.base, live: [], prepare, rootDeps: h.rootDeps });
  };
  // the Chief of Staff's session and a builder's, from a directory with no marker: their own project and the ones it serves
  for (const role of ['chief-of-staff', 'builder']) {
    const t = start();
    const r = run(t, inSession(t.h.acme.dirs[role]));
    assert.equal(r.code, 3, r.out);
    assert.doesNotMatch(r.out, /outside a role session/);
    assert.match(r.out, /1 other product is left to that product's own Chief of Staff or the watchdog's host run \(exit 3, not a failure\): elsewhere/);
    assert.ok(!t.fc.installs().some((c) => c.cwd === t.e.dir), `${role}: nothing was run in the other product's folder`);
    assert.ok(t.fc.installs().some((c) => c.cwd === t.h.garden.dirs.builder), 'its own and the served product are upgraded');
  }
  // the same blank command with no session above it is a run from outside, and the whole host is upgraded
  const o = start();
  const out = run(o, noSession());
  assert.equal(out.code, 0, out.out);
  assert.match(out.out, /outside a role session/);
  assert.ok(o.fc.installs().some((c) => c.cwd === o.e.dir));
  // a session started inside another, and a role named where the processes cannot be read, run nothing
  const t = start();
  const two = run(t, tree([{ comm: 'node' }, { comm: 'bash' }, claude(t.h.acme.dirs['chief-of-staff']), { comm: 'bash' }, claude(t.h.acme.dirs.builder)]));
  assert.equal(two.code, 1);
  assert.match(two.out, /^upgrade-teams\.js: refused: the Claude Code processes above this command are for more than one role folder/);
  const sealed = tree([{ comm: 'node' }, { comm: 'bash' }, { comm: 'bwrap' }], { sandbox: true });
  const blind = run(t, sealed, { env: { DELIVERY_ROLE: 'chief-of-staff' } });
  assert.equal(blind.code, 1);
  assert.match(blind.out, /^upgrade-teams\.js: refused: DELIVERY_ROLE is set, and whether a role session runs this command cannot be read \(process 1 here is bwrap/);
  // blank variables inside a sandbox any session can make around a command are not a run from outside either
  const wrapped = run(t, sealed);
  assert.equal(wrapped.code, 1);
  assert.match(wrapped.out, /^upgrade-teams\.js: refused: whether a role session runs this command cannot be read \(process 1 here is bwrap.*\), and this sandbox is one any session can make around a command, so it is not taken as a run from outside any role session \(a container that is itself a user namespace, .* a known gap, and there it runs from the Chief of Staff's own session\)\. Run it outside the sandbox\.$/);
  // nor is a session Claude Code's background service hosts inside a role session's unit: that role session can
  // ask the service for one. A dry run changes nothing and still runs
  const hosted = FP.hostedSession(t.h.base, { unit: 'delivery-role-chief-of-staff-0a1b2c3d.service' });
  const fromHosted = run(t, hosted);
  assert.equal(fromHosted.code, 1);
  assert.match(fromHosted.out, /^upgrade-teams\.js: refused: the Claude Code session that runs this command is hosted by Claude Code's background service, which runs inside delivery-role-chief-of-staff-0a1b2c3d\.service, the unit of a role session: .* Run it from a terminal, or leave it to the watchdog's host run\.$/);
  assert.deepEqual(t.fc.calls, []);
  assert.notEqual(U.main(['--dry-run'], { env: blank, cwd: t.h.base, procs: hosted, config: t.h.config, run: t.fc.run, bin: 'fakeclaude', home: t.h.base, live: [], rootDeps: t.h.rootDeps }).code, 1);
});

test('upgrade-teams: a restart-only run refreshes nothing, installs nothing and prepares nothing; a time budget stops new folders and names them', () => {
  const restarts = [];
  const revive = (root, team, o) => { restarts.push(o.restartOnly); return { restarted: { builder: { pid: 9 } } }; };
  const h3 = host({ released: '0.65.19' });
  const fc3 = fakeClaude(h3, { next: '0.65.19' });
  const prepared = [];
  const x = U.upgrade({ project: null, dryRun: false, restartOnly: true }, { env: cosEnv(h3), cwd: h3.acme.dirs['chief-of-staff'], who: who(h3), config: h3.config, run: fc3.run, bin: 'fakeclaude', home: h3.base, live: [{ sessionId: 'b1', cwd: h3.acme.dirs.builder, status: 'idle', pid: 2 }], prepare: () => { prepared.push(1); throw new Error('no'); }, revive, reviveDeps: { loadedOf: () => '0.65.18' }, rootDeps: h3.rootDeps });
  assert.equal(fc3.calls.length, 0, 'no claude command at all');
  assert.equal(prepared.length, 0);
  assert.match(x.lines.join('\n'), /restart pass: no refresh, install or prepare/);
  assert.ok(restarts.some((r2) => r2.includes('builder')));
  // the budget: the clock jumps past it after the first folder
  const h4 = host({ released: '0.65.18' });
  const fc4 = fakeClaude(h4, { next: '0.65.19' });
  let t = 0;
  const y = U.upgrade({ project: null, dryRun: false, budgetMs: 1000, noRestart: true }, { clock: () => (t += 600), env: cosEnv(h4), cwd: h4.acme.dirs['chief-of-staff'], who: who(h4), config: h4.config, run: fc4.run, bin: 'fakeclaude', home: h4.base, live: [], prepare: (ip) => ({ pluginRoot: ip, prepareRole: (o) => h4.prepared(path.join(o.teamDir, o.instance), path.basename(o.pluginRoot)) }), rootDeps: h4.rootDeps });
  assert.equal(y.code, 1);
  assert.ok(y.failed.some((f) => /time budget of this attempt/.test(f.why)));
  assert.ok(fc4.installs().length < h4.all.length, 'not every folder was reached');
});

// ---- a role retired in team.json whose folder was prepared before (0.65.29) ----
const retire = (p, inst, retired = true) => {
  const f = path.join(p.root, '.delivery', 'team', 'team.json');
  const t = JSON.parse(fs.readFileSync(f, 'utf8'));
  t.roles.find((r) => r.id === inst).retired = retired;
  fs.writeFileSync(f, JSON.stringify(t));
};
const byDirOf = (fc, d) => fc.installs().filter((c) => c.cwd === d).map((c) => c.argv);

test('upgrade-teams: a retired role\'s prepared folder has its install removed and is not prepared; the folder stays, the version read passes, and made active again it is installed and prepared', () => {
  const h = host({ released: '0.65.18' });
  const dir = h.garden.dirs.builder;
  retire(h.garden, 'builder');
  // on the release it is nothing to fix, and it is said; behind the release it fails the read until the upgrade ran
  assert.equal(read(h).code, 0, read(h).out);
  assert.match(read(h).out, /builder +retired +installed 0\.65\.18  no session: the next upgrade removes this install and keeps the folder/);
  h.release('0.65.19');
  assert.match(read(h).out, /garden\/builder: retired in team\.json, and its folder still has the delivery plugin 0\.65\.18/);
  const dry = fakeClaude(h);
  assert.match(go(h, ['--dry-run'], dry).out, /garden\/builder: retired in team\.json: would remove its plugin install \(0\.65\.18\)/);
  assert.equal(dry.calls.length, 0);

  const fc = fakeClaude(h);
  const r = go(h, [], fc);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(byDirOf(fc, dir), [['plugin', 'uninstall', 'delivery@ai-augmentation-systems', '--scope', 'local']]);
  assert.match(r.out, /garden\/builder: retired in team\.json: its plugin install is removed; the folder and its records stay/);
  assert.ok(!r.prepared.some((p) => p.root === h.garden.root && p.instance === 'builder'));
  assert.ok(fs.existsSync(path.join(dir, '.delivery-role.json')));
  const v = V.main(['--json'], { who: who(h), config: h.config, live: [], rootDeps: h.rootDeps, env: {} });
  assert.equal(v.code, 0, v.out);
  assert.doesNotMatch(v.out, /garden-team\/builder/);

  // a later run has nothing to do there
  const again = fakeClaude(h);
  assert.equal(go(h, [], again).code, 0);
  assert.deepEqual(byDirOf(again, dir), []);

  retire(h.garden, 'builder', false);
  assert.match(read(h).out, /garden\/builder: no delivery plugin install/);
  const back = fakeClaude(h);
  const b = go(h, [], back);
  assert.equal(b.code, 0, b.out);
  assert.deepEqual(byDirOf(back, dir).map((a) => a[1]), ['install']);
  assert.ok(b.prepared.some((p) => p.root === h.garden.root && p.instance === 'builder'));
  assert.equal(read(h).code, 0);
});

const teamJson = (root, f) => { const p = path.join(root, '.delivery', 'team', 'team.json'); fs.writeFileSync(p, JSON.stringify(f(JSON.parse(fs.readFileSync(p, 'utf8'))))); };
const uninstalled = (fc) => fc.installs().filter((c) => c.argv[1] === 'uninstall').map((c) => c.cwd);

test('upgrade-teams: the prepared folder of a role taken out of team.json is no failure for good: its install is removed, never under an open session, and the folder stays', () => {
  const h = host({ released: '0.65.18' });
  const dir = h.garden.dirs.builder;
  teamJson(h.garden.root, (t) => ({ ...t, roles: t.roles.filter((r) => r.id !== 'builder') }));
  h.release('0.65.19');
  assert.match(read(h).out, /garden\/builder: no longer in team\.json, and its folder still has the delivery plugin 0\.65\.18/);
  const held = fakeClaude(h);
  assert.equal(go(h, [], held, { live: [{ cwd: dir, name: 'x', status: 'idle', pid: 4242, sessionId: 's-b' }] }).code, 3);
  assert.deepEqual(uninstalled(held), []);
  const fc = fakeClaude(h);
  const r = go(h, [], fc);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(byDirOf(fc, dir).map((a) => a[1]), ['uninstall']);
  assert.match(r.out, /garden\/builder: no longer in team\.json: its plugin install is removed; the folder and its records stay/);
  assert.ok(!r.prepared.some((p) => p.instance === 'builder' && p.root === h.garden.root));
  assert.ok(fs.existsSync(path.join(dir, '.delivery-role.json')));
  assert.equal(read(h).code, 0);
});

test('upgrade-teams: an install is removed only from the folder whose marker names that very role and project; a second checkout, a renamed folder and a wrong roster entry lose no live install, and are named once', () => {
  const named = (out) => out.split('\n').filter((l) => /is not its folder/.test(l));
  // a second checkout of the project (same name, so the same team folder) where the role is retired
  const a = host({ released: '0.65.19' });
  const copy = path.join(a.base, 'garden-copy');
  fs.cpSync(a.garden.root, copy, { recursive: true });
  retire({ root: copy }, 'builder');
  writeInstalls(a.config, [copy], '0.65.19');
  const fa = fakeClaude(a);
  const ra = go(a, [], fa, { rootDeps: { ...a.rootDeps, roots: [...a.rootDeps.roots, copy] } });
  assert.deepEqual(uninstalled(fa), [], ra.out);
  // its other role leads to the first checkout's folder as well: the copy is refused whole
  assert.match(ra.out, new RegExp(`^garden-copy: the team at ${copy} is refused: its team\\.json \\(project "garden"\\) names ${a.garden.dirs['product-manager']} for product-manager, which is not its folder`, 'm'));
  assert.ok(ra.prepared.every((p) => p.root !== copy), 'no folder is prepared for the copy');
  assert.match(named(read(a).out).join('\n'), /is refused/);

  // a folder renamed by hand: at the retired role's path, holding the live builder-1
  const b = host({ released: '0.65.19' });
  const m = path.join(b.garden.dirs.builder, '.delivery-role.json');
  teamJson(b.garden.root, (t) => ({ ...t, roles: t.roles.map((r) => (r.id === 'builder' ? { ...r, instances: [{ id: 'builder', retired: true }, 'builder-1'] } : r)) }));
  fs.writeFileSync(m, JSON.stringify({ ...JSON.parse(fs.readFileSync(m, 'utf8')), instance: 'builder-1' }));
  const fb = fakeClaude(b);
  const rb = go(b, [], fb);
  assert.deepEqual(uninstalled(fb), [], rb.out);
  assert.match(named(rb.out).join('\n'), /its role marker says it is builder-1 of/);

  // a roster entry that names another team's live folder for the retired role
  const c = host({ released: '0.65.19' });
  retire(c.garden, 'builder');
  fs.writeFileSync(path.join(c.garden.root, '.delivery', 'team', 'roster.json'), JSON.stringify({ instances: { builder: { role_dir: c.acme.dirs.builder } } }));
  const fc = fakeClaude(c);
  const rc = go(c, [], fc);
  assert.ok(!uninstalled(fc).includes(c.acme.dirs.builder), rc.out);
  assert.equal(named(rc.out).length, 1);
  assert.deepEqual(uninstalled(fc), [c.garden.dirs.builder], 'the folder that is its own still goes');

  // a marker rewritten between the read and the removal is read again
  const d = host({ released: '0.65.19' });
  retire(d.garden, 'builder');
  const md = path.join(d.garden.dirs.builder, '.delivery-role.json');
  const fd = fakeClaude(d);
  const rd = go(d, [], fd, { live: () => { fs.writeFileSync(md, JSON.stringify({ ...JSON.parse(fs.readFileSync(md, 'utf8')), instance: 'builder-1' })); return []; } });
  assert.deepEqual(uninstalled(fd), [], rd.out);
});

test('upgrade-teams: a unit that runs, or a Remote Control server with no session listed, holds a retired role\'s install; neither running, it goes', () => {
  const h = host({ released: '0.65.19' });
  const dir = h.garden.dirs.builder;
  retire(h.garden, 'builder');
  const units = path.join(h.base, '.config', 'systemd', 'user');
  fs.mkdirSync(units, { recursive: true });
  fs.writeFileSync(path.join(units, 'garden-builder.service'), `[Service]\nWorkingDirectory=${dir}\nExecStart=/usr/bin/claude remote-control --spawn same-dir\n`);
  const systemctl = (state) => (c, a) => { if (a[1] === 'is-active') return `${state}\n`; return 'enabled\n'; };
  const none = { exec: systemctl('inactive'), ps: () => '', cwdOf: () => null };
  const hold = (runDeps, why) => {
    const fc = fakeClaude(h);
    const r = go(h, [], fc, { runDeps });
    assert.equal(r.code, 3, r.out);
    assert.deepEqual(uninstalled(fc), []);
    assert.match(r.out, why);
    assert.match(r.out, /1 retired role keeps its install until no session or server runs there/);
  };
  hold({ ...none, exec: systemctl('active') }, /the unit garden-builder\.service runs there: stop it with systemctl --user disable --now garden-builder\.service/);
  hold({ ...none, exec: () => { throw new Error('no bus'); } }, /the unit garden-builder\.service runs there/);
  hold({ ...none, ps: () => '  1 /sbin/init\n 77 /usr/bin/claude remote-control --spawn same-dir\n', cwdOf: (p) => (p === 77 ? path.join(dir, 'src') : null) }, /a Remote Control server runs there \(pid 77\): end it/);
  hold({ ...none, ps: () => { throw new Error('ps failed'); } }, /the running processes could not be listed \(ps failed\)/);
  // another folder's server holds nothing here
  const fc = fakeClaude(h);
  const r = go(h, [], fc, { runDeps: { ...none, ps: () => '77 claude remote-control\n78 claude --resume x\n', cwdOf: (p) => (p === 77 ? h.garden.dirs['product-manager'] : dir) } });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(uninstalled(fc), [dir]);
});

test('upgrade-teams: a session listed by the real path of a symlinked team folder holds a retired role\'s install', () => {
  const h = host({ released: '0.65.19' });
  retire(h.garden, 'builder');
  const team = path.join(h.base, 'garden-team');
  const place = path.join(h.base, 'realplace');
  fs.renameSync(team, place);
  fs.symlinkSync(place, team);
  const fc = fakeClaude(h);
  const r = go(h, [], fc, { live: [{ cwd: path.join(place, 'builder'), status: 'idle', pid: 7, sessionId: 's' }] });
  assert.equal(r.code, 3, r.out);
  assert.deepEqual(uninstalled(fc), []);
  assert.match(r.out, /a session is open in its folder/);
});

test('upgrade-teams: a retired role\'s install that cannot be removed is a failure, and holds back no other role\'s restart', () => {
  const h = host({ released: '0.65.19' });
  const dir = h.garden.dirs.builder;
  retire(h.garden, 'builder');
  const revived = [];
  const revive = (root, team, o) => { revived.push(...o.restartOnly); return { restarted: Object.fromEntries(o.restartOnly.map((i) => [i, { pid: 1 }])), a: { stale: [], restart: true } }; };
  const r = go(h, [], fakeClaude(h, { fail: new Set([dir]) }), { live: [{ cwd: h.acme.dirs.builder, status: 'idle', pid: 9, sessionId: 's' }], revive, reviveDeps: { unitOf: () => null, loadedOf: () => '0.65.18', opts: {} } });
  assert.equal(r.code, 1, r.out);
  assert.deepEqual(revived, ['builder']);
  assert.match(r.out, /acme\/builder: restarted onto 0\.65\.19[\s\S]*NOT upgraded: 1 failed\n {2}garden\/builder: plugin-local\.js uninstall exited 1/);
  // a live role's failure still stops the run before any restart
  revived.length = 0;
  assert.equal(go(h, [], fakeClaude(h, { fail: new Set([h.garden.dirs['product-manager']]), next: '0.65.20' }), { live: [{ cwd: h.acme.dirs.builder, status: 'idle', pid: 9, sessionId: 's' }], revive }).code, 1);
  assert.deepEqual(revived, []);
});

test('upgrade-teams: a retired role\'s install is never removed under an open session, nor when the sessions cannot be listed; it is named, waits without failing, and goes once the session is gone', () => {
  const h = host({ released: '0.65.18' });
  const dir = h.garden.dirs.builder;
  retire(h.garden, 'builder');
  h.release('0.65.19');
  const reviveDeps = { unitOf: (d) => (d === dir ? 'garden-builder.service' : null), loadedOf: () => '0.65.18', opts: {} };
  const revived = [];
  const revive = (root, team, o) => { revived.push(...o.restartOnly); return { restarted: {}, a: { stale: [], restart: true } }; };
  // in a directory below the folder, or by the role's own session name from anywhere
  for (const s of [{ cwd: path.join(dir, 'src'), status: 'idle', pid: 7, sessionId: 's1' }, { cwd: '/elsewhere', name: 'builder@garden', status: 'busy', pid: 8, sessionId: 's2' }]) {
    const fc = fakeClaude(h);
    const r = go(h, [], fc, { live: [s], reviveDeps, revive });
    assert.equal(r.code, 3, r.out);
    assert.deepEqual(byDirOf(fc, dir), []);
    assert.match(r.out, new RegExp(`garden/builder: retired, and its plugin install is still there: a session is still open there \\(${s.status}, pid ${s.pid}\\).*systemctl --user disable --now garden-builder\\.service`));
    assert.match(r.out, /1 retired role keeps its install until no session or server runs there/);
  }
  assert.deepEqual(revived, [], 'a retired role\'s session is never restarted');
  const v = TV.snapshot({ roots: [h.acme.root, h.garden.root], config: h.config, live: [{ cwd: dir, status: 'idle', pid: 7 }] });
  assert.equal(v.ok, false);
  assert.equal(v.restartOnly, true, 'the open session is all that is left, so the hourly run neither reinstalls nor backs off');

  const fc = fakeClaude(h);
  const n = go(h, [], fc, { live: null });
  assert.equal(n.code, 3, n.out);
  assert.match(n.out, /the open sessions could not be listed/);
  assert.deepEqual(byDirOf(fc, dir), []);

  const done = fakeClaude(h);
  assert.equal(go(h, [], done).code, 0);
  assert.deepEqual(byDirOf(done, dir).map((a) => a[1]), ['uninstall']);
});

test('upgrade-teams: an uninstall that fails, or leaves the record, is a failure that names the folder; --project reaches a retired role\'s folder too', () => {
  const h = host({ released: '0.65.19' });
  const dir = h.garden.dirs.builder;
  retire(h.garden, 'builder');
  const bad = go(h, [], fakeClaude(h, { fail: new Set([dir]) }));
  assert.equal(bad.code, 1);
  assert.match(bad.out, /garden\/builder: plugin-local\.js uninstall exited 1/);
  const fc = fakeClaude(h);
  const kept = go(h, [], { ...fc, run: (bin, argv, opts) => (argv[1] === 'uninstall' ? { status: 0 } : fc.run(bin, argv, opts)) });
  assert.equal(kept.code, 1);
  assert.match(kept.out, /after the uninstall the folder still holds an install/);
  const one = fakeClaude(h);
  assert.equal(go(h, ['--project', h.garden.root], one).code, 0);
  assert.deepEqual(byDirOf(one, dir).map((a) => a[1]), ['uninstall']);
});

// Owner rule, 2026-12-23: whoever can update the folders does it, and any following update does it by itself. The
// projects of the host with real git repositories: a bare remote each, the shared checkout, and a clone per role.
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' };
const git = (cwd, ...a) => require('child_process').execFileSync('git', a, { cwd, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const TEAM = path.join('.delivery', 'team', 'team.json');
function withGit(h, p) {
  const bare = path.join(h.base, `${p.name}.git`);
  fs.mkdirSync(bare); git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(p.root, 'init', '-q', '-b', 'main'); git(p.root, 'add', '-A'); git(p.root, 'commit', '-q', '-m', 'one');
  git(p.root, 'remote', 'add', 'origin', bare); git(p.root, 'push', '-q', '-u', 'origin', 'main');
  for (const d of Object.values(p.dirs)) git(d, 'clone', '-q', bare, 'project');
  const work = path.join(h.base, `${p.name}-work`); git(h.base, 'clone', '-q', bare, work);
  return {
    head: (d) => git(d, 'rev-parse', 'HEAD'),
    // somebody merges a change on the remote's default branch
    merge: (file, text) => { fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true }); fs.writeFileSync(path.join(work, file), text); git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'change'); git(work, 'push', '-q', 'origin', 'main'); return git(work, 'rev-parse', 'HEAD'); },
    team: (change) => { const t = JSON.parse(fs.readFileSync(path.join(work, TEAM), 'utf8')); change(t); return JSON.stringify(t); },
  };
}

test('followProjects: the shared checkout and the checkouts of roles with no session open follow the default branch; an open session, a running wake or an unread session list leaves a role\'s own as it is', () => {
  const h = host();
  const g = withGit(h, h.acme);
  const old = g.head(h.acme.root);
  const now = g.merge('plan.md', 'v2\n');
  const chief = path.join(h.acme.dirs['chief-of-staff'], 'project');
  const builder = path.join(h.acme.dirs.builder, 'project');
  const unread = U.followProjects([h.acme.root], { env: GIT_ENV, live: () => null });
  assert.equal(g.head(h.acme.root), now);
  assert.deepEqual([g.head(chief), g.head(builder)], [old, old]);
  assert.match(unread.lines.join('\n'), /left as they are: chief-of-staff \(the open sessions could not be listed\)/);
  // a session open anywhere in the role's folder
  const r = U.followProjects([h.acme.root, h.garden.root], { env: GIT_ENV, live: () => [{ cwd: chief, status: 'idle', sessionId: 's' }] });
  assert.deepEqual([g.head(chief), g.head(builder)], [old, now]);
  assert.match(r.lines.join('\n'), /^acme: project checkouts of roles brought up to date: builder$/m);
  assert.match(r.lines.join('\n'), /^acme: project checkouts of roles left as they are: chief-of-staff \(a session is open\)$/m);
  assert.deepEqual(r.projects.map((p) => p.state), ['current'], 'a project that is no git checkout is passed over in silence');
  // a wake that still runs is a session the list may not show yet
  const WD = require('./lib/watchdog.js');
  const at = new Date().toISOString();
  WD.log(h.acme.root, { type: 'wake', at, instance: 'chief-of-staff', pid: 4242 });
  const alive = WD.pidAlive;
  WD.pidAlive = (pid) => pid === 4242;
  try { U.followProjects([h.acme.root], { env: GIT_ENV, live: () => [] }); } finally { WD.pidAlive = alive; }
  assert.equal(g.head(chief), old);
  U.followProjects([h.acme.root], { env: GIT_ENV, live: () => [] });
  assert.equal(g.head(chief), now);
  assert.deepEqual(U.followProjects([h.acme.root], { env: GIT_ENV, live: () => [] }).lines, [], 'nothing to do is nothing to say');
});

test('upgrade-teams by hand brings the projects it acts on up to date before it reads their team.json; a dry run and a restart pass touch none', () => {
  const h = host({ released: '0.65.19' });
  const g = withGit(h, h.garden);
  const now = g.merge(TEAM, g.team((t) => { t.roles.find((r) => r.id === 'builder').retired = true; }));
  const old = g.head(h.garden.root);
  const extra = { runDeps: { ps: () => '' } };
  go(h, ['--dry-run'], fakeClaude(h), extra);
  assert.equal(g.head(h.garden.root), old);
  const fc = fakeClaude(h);
  const r = go(h, [], fc, extra);
  assert.equal(r.code, 0, r.out);
  assert.equal(g.head(h.garden.root), now);
  assert.match(r.out, /^garden: the project folder is brought up to date, /m);
  assert.deepEqual(fc.installs().filter((c) => c.argv[1] === 'uninstall').map((c) => c.cwd), [h.garden.dirs.builder], 'the role it retires loses its install in the same run');
});

test('the host\'s hourly look, every folder already on the release: a role retired on the remote of a served product loses its install in the same run, under the owner\'s pause too, and a file in the way is one open warning until it is gone', () => {
  const watchdog = require('./watchdog.js');
  const Wn = require('./lib/warnings.js');
  const h = host({ released: '0.65.19' });
  const g = withGit(h, h.garden);
  const env = { ...GIT_ENV, DELIVERY_SEALED_RUN: '1', CLAUDE_CONFIG_DIR: h.config, XDG_CONFIG_HOME: path.join(h.base, '.config'), XDG_STATE_HOME: path.join(h.base, 'state') };
  const fc = fakeClaude(h);
  let prepared = [];
  const prepare = (installPath) => ({ pluginRoot: installPath, prepareRole: (o) => { prepared.push(`${path.basename(o.projectRoot)}/${o.instance}`); h.prepared(path.join(o.teamDir, o.instance), path.basename(o.pluginRoot)); } });
  let live = [];
  const look = (at) => watchdog.autoUpgrade(h.acme.root, { env, home: h.base, now: at, dryRun: false, deps: { live, paused: true, refresh: () => ({ ok: true }), upgradeDeps: { run: fc.run, bin: 'fakeclaude', prepare, live, rootDeps: h.rootDeps, runDeps: { ps: () => '' } } } }).join('\n');
  const removed = () => fc.installs().filter((c) => c.argv[1] === 'uninstall').map((c) => c.cwd);
  look('2026-12-23T10:00:00Z');
  assert.equal(prepared.length, 4, 'the first look applies the manifests it has not seen');
  prepared = [];
  assert.equal(look('2026-12-23T11:00:01Z'), '', 'nothing changed: nothing said, nothing run');
  assert.deepEqual(prepared, []);
  // team.json changes on the remote; a session is still open in the folder of the role it retires
  const now = g.merge(TEAM, g.team((t) => { t.roles.find((r) => r.id === 'builder').retired = true; }));
  live = [{ cwd: h.garden.dirs.builder, sessionId: 's', status: 'idle', pid: 1 }];
  const out = look('2026-12-23T12:00:02Z');
  assert.match(out, /^garden: the project folder is brought up to date, /m);
  assert.equal(g.head(h.garden.root), now);
  assert.deepEqual(removed(), [], 'never under an open session');
  assert.deepEqual(prepared, ['garden/product-manager'], 'the folders of the project that changed are prepared again, and no other');
  // the open session holds the removal alone: no folder is prepared again and again for it
  prepared = [];
  look('2026-12-23T12:30:02Z');
  look('2026-12-23T13:00:03Z');
  assert.deepEqual([prepared, removed()], [[], []]);
  // the session is gone: the next attempt removes it, with nobody asking
  live = [];
  look('2026-12-23T13:30:03Z');
  look('2026-12-23T14:00:04Z');
  assert.deepEqual([prepared, removed()], [[], [h.garden.dirs.builder]]);
  prepared = [];
  look('2026-12-23T14:30:04Z');
  assert.deepEqual(prepared, [], 'applied once, and done');
  // a local file in the way: said, one open warning in that project, everything as it was; gone, it is resolved
  const last = g.merge('notes.md', 'theirs\n');
  fs.writeFileSync(path.join(h.garden.root, 'notes.md'), 'mine\n');
  const open = () => Wn.list(h.garden.root).filter((w) => w.kind === 'project-behind' && !w.acked_by).map((w) => w.detail);
  for (const at of ['2026-12-23T15:00:05Z', '2026-12-23T16:00:06Z']) {
    assert.match(look(at), /^garden: the project folder is left as it is \(\S+\): local files are in the way of the update: notes\.md$/m);
    assert.deepEqual(open(), ['garden: the project folder does not follow its remote: local files are in the way of the update: notes.md']);
  }
  assert.equal(fs.readFileSync(path.join(h.garden.root, 'notes.md'), 'utf8'), 'mine\n');
  fs.unlinkSync(path.join(h.garden.root, 'notes.md'));
  look('2026-12-23T17:00:07Z');
  assert.equal(g.head(h.garden.root), last);
  assert.deepEqual(open(), []);
});

// a host whose hourly look runs with fakes for the marketplace and the installs, and real git
// its own config folder: the home's team list is shared by every test file that runs at the same time
function hourly(h, { fail } = {}) {
  const watchdog = require('./watchdog.js');
  const Wn = require('./lib/warnings.js');
  const env = { ...GIT_ENV, DELIVERY_SEALED_RUN: '1', CLAUDE_CONFIG_DIR: h.config, XDG_CONFIG_HOME: path.join(h.base, '.config'), XDG_STATE_HOME: path.join(h.base, 'state') };
  const fc = fakeClaude(h, { fail });
  const s = { env, fc, now: 0, prepared: [], restarted: [], live: [], refuse: null, projects: undefined, loaded: null };
  const prepare = (installPath) => ({ pluginRoot: installPath, prepareRole: (o) => {
    const name = `${path.basename(o.projectRoot)}/${o.instance}`;
    if (s.refuse && s.refuse(o)) throw new Error('manifest invalid:\n  team.json: roles[0] has no model');
    s.prepared.push(name); h.prepared(path.join(o.teamDir, o.instance), path.basename(o.pluginRoot));
    if (s.preparedAt) { const f = path.join(o.teamDir, o.instance, '.delivery-role.json'); const m = JSON.parse(fs.readFileSync(f, 'utf8')); m.plugin_installs.push({ version: path.basename(o.pluginRoot), at: '2026-12-23T09:28:30.000Z', prepared: s.preparedAt }); fs.writeFileSync(f, JSON.stringify(m)); }
  } });
  const revive = (root, team, o) => { s.restarted.push(...o.restartOnly.map((i) => `${path.basename(root)}/${i}`)); return { restarted: Object.fromEntries(o.restartOnly.map((i) => [i, { pid: 1 }])) }; };
  s.look = (at) => { s.prepared = []; s.restarted = []; return watchdog.autoUpgrade(h.acme.root, { env, home: h.base, now: at, dryRun: false, deps: { live: s.live, loadedOf: s.loadedOf || (() => s.loaded), paused: false, refresh: () => ({ ok: true }), projects: s.projects, read: s.read, upgradeDeps: { clock: () => s.now, run: (bin, argv, opts) => { if (s.takes) s.now += s.takes(opts.cwd, argv[1]); return fc.run(bin, argv, opts); }, bin: 'fakeclaude', prepare, revive, live: s.live, rootDeps: h.rootDeps, runDeps: { ps: () => '' }, reviveDeps: { loadedOf: s.loadedOf || (() => s.loaded), pausedOf: () => false, unitOf: () => null } } } }).join('\n'); };
  s.open = (p, kind) => Wn.list(p.root).filter((w) => w.kind === kind && !w.acked_by).map((w) => w.detail);
  return s;
}

test('a folder an install outside the upgrade left on the release but prepared with the version before: the next look prepares it, and restarts every session that began before that, one restarted after the install too', () => {
  const h = host({ released: '0.65.19' });
  const s = hourly(h);
  s.look('2026-12-23T08:00:00Z');
  // the install of two folders at 09:28, with no prepare-role after it, as the retired route of the plugin's own team made it
  const { 'chief-of-staff': cos, builder } = h.acme.dirs;
  const at = '2026-12-23T09:28:30.000Z';
  const ip = path.join(h.config, 'plugins', 'installed_plugins.json');
  const j = JSON.parse(fs.readFileSync(ip, 'utf8'));
  for (const e of Object.values(j.plugins)[0]) if ([cos, builder].includes(e.projectPath)) e.lastUpdated = at;
  fs.writeFileSync(ip, JSON.stringify(j));
  for (const d of [cos, builder]) { const f = path.join(d, '.delivery-role.json'); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), prepared_with: '0.65.18', plugin_installs: [{ version: '0.65.18', at: '2026-12-22T00:00:00.000Z' }] })); }
  // one session was restarted after it, the other was not: both have the older brief and settings
  const startedAt = (iso) => Date.parse(iso);
  s.live = [{ cwd: builder, sessionId: 'new', status: 'idle', pid: 1, startedAt: startedAt('2026-12-23T09:29:21Z') }, { cwd: cos, sessionId: 'old', status: 'idle', pid: 2, startedAt: startedAt('2026-12-23T07:00:00Z') }];
  s.loadedOf = TV.loadedVersion(h.config, { loadedInstalled: () => false });
  const now = () => V.main([], { who: who(h), config: h.config, live: s.live, loadedOf: s.loadedOf, rootDeps: h.rootDeps, env: {} });
  const before = now();
  assert.match(before.out, /acme\/builder: installed 0\.65\.19, but prepared with 0\.65\.18/);
  assert.match(before.out, /acme\/builder: the running session loaded 0\.65\.18, not 0\.65\.19/);
  // as prepare-role records it (team-versions.test.js)
  s.preparedAt = '2026-12-23T10:00:01Z';
  s.look('2026-12-23T10:00:01Z');
  assert.deepEqual(s.prepared.sort(), ['acme/builder', 'acme/chief-of-staff']);
  assert.deepEqual(s.restarted.sort(), ['acme/builder', 'acme/chief-of-staff']);
  for (const x of s.live) x.startedAt = startedAt('2026-12-23T10:01:00Z');
  const after = now();
  assert.equal(after.code, 0, after.out);
});

test('a team.json that takes another project\'s name touches none of that project\'s role folders: it is refused whole, with a warning in it, by hand and at the hourly look, and the others go on', () => {
  const h = host({ released: '0.65.19' });
  const g = withGit(h, h.garden);
  const s = hourly(h);
  s.look('2026-12-23T10:00:00Z');
  // garden's team.json now says it is acme, whose builder it then leads to
  const was = fs.readFileSync(path.join(h.garden.root, TEAM), 'utf8');
  g.merge(TEAM, g.team((t) => { t.project = 'acme'; }));
  const markers = () => Object.values(h.acme.dirs).map((d) => JSON.parse(fs.readFileSync(path.join(d, '.delivery-role.json'), 'utf8')).project_root);
  const checkout = path.join(h.acme.dirs.builder, 'project');
  git(h.acme.dirs.builder, 'clone', '-q', path.join(h.base, 'garden.git'), 'project');
  git(checkout, 'reset', '-q', '--hard', 'HEAD~1');
  const old = git(checkout, 'rev-parse', 'HEAD');
  const out = s.look('2026-12-23T11:00:01Z');
  assert.match(out, /its team\.json \(project "acme"\) names \S+acme-team\/builder for builder, which is not its folder/);
  assert.deepEqual(s.prepared, [], 'nothing is prepared for it');
  assert.equal(git(checkout, 'rev-parse', 'HEAD'), old, 'nor is a role\'s checkout touched');
  assert.deepEqual(markers(), [h.acme.root, h.acme.root]);
  assert.equal(s.open(h.garden, 'project-held').length, 1);
  assert.deepEqual([s.open(h.acme, 'project-held'), s.open(h.acme, 'upgrade')], [[], []]);
  assert.match(require('./lib/team-versions.js').startProblem(h.garden.root, h.acme.dirs.builder, { config: h.config }), /is refused/);
  const hand = go(h, [], fakeClaude(h), { env: { ...GIT_ENV, CLAUDE_CONFIG_DIR: h.config } });
  assert.equal(hand.code, 1);
  assert.deepEqual([...new Set(hand.prepared.map((p) => p.root))], [h.acme.root], 'the other project is upgraded');
  // corrected on the remote: the next look takes it, and the warning ends
  g.merge(TEAM, was);
  s.look('2026-12-23T12:00:02Z');
  assert.deepEqual(s.open(h.garden, 'project-held'), []);
});

test('the hourly look: one project\'s invalid team.json holds up no other project\'s upgrade or restart, backs nothing off, and is taken as soon as it is fixed', () => {
  const h = host({ released: '0.65.19' });
  const s = hourly(h);
  s.look('2026-12-23T10:00:00Z');
  const file = path.join(h.garden.root, TEAM);
  const was = fs.readFileSync(file, 'utf8');
  for (const [n, broken] of [[11, () => fs.writeFileSync(file, '{ not json')], [15, () => { fs.writeFileSync(file, `${was}\n`); s.refuse = (o) => o.projectRoot === h.garden.root; }]]) {
    broken();
    // another project's folder is on an older version, and a session of it loaded one
    h.set(h.acme.dirs.builder, '0.65.18');
    s.live = [h.acme.dirs['chief-of-staff'], h.garden.dirs.builder].map((cwd, i) => ({ cwd, sessionId: `s${i}`, status: 'idle', pid: i + 1 }));
    s.loaded = '0.65.18';
    const out = s.look(`2026-12-23T${n}:00:01Z`);
    assert.deepEqual(s.prepared, ['acme/builder'], out);
    assert.deepEqual(s.restarted, ['acme/chief-of-staff'], out);
    assert.equal(s.open(h.garden, 'project-held').length, 1, out);
    assert.deepEqual(s.open(h.acme, 'upgrade'), [], 'it is no failed upgrade');
    // nor at a pass between two looks, although its folders are on the release
    assert.doesNotMatch(s.look(`2026-12-23T${n}:20:01Z`), /^Upgrade: every role folder is on the release/m);
    assert.deepEqual(s.restarted, ['acme/chief-of-staff']);
    s.loaded = '0.65.19';
    s.look(`2026-12-23T${n + 1}:00:02Z`);
    fs.writeFileSync(file, `${was}${' '.repeat(n)}`); s.refuse = null;
    s.look(`2026-12-23T${n + 2}:00:03Z`);
    assert.deepEqual(s.prepared.sort(), ['garden/builder', 'garden/product-manager'], 'the next look applies it');
    assert.deepEqual(s.open(h.garden, 'project-held'), []);
  }
});

test('the hourly look: a project that cannot be brought up to date for a passing reason is a warning from the third look in a row', () => {
  const h = host({ released: '0.65.19' });
  const s = hourly(h);
  let state = 'unreachable';
  s.projects = (roots) => ({ lines: [], projects: roots.filter((r) => r === h.garden.root).map((root) => ({ root, state, passing: state !== 'current', behind: state === 'current' ? '' : `garden: ${state}` })) });
  const seen = (hour) => { s.look(`2026-12-23T${hour}:00:0${hour - 10}Z`); return s.open(h.garden, 'project-behind'); };
  assert.deepEqual([seen(10), seen(11)], [[], []]);
  state = 'current';
  assert.deepEqual(seen(12), [], 'one that works starts the count again');
  state = 'busy';
  assert.deepEqual([seen(13), seen(14), seen(15), seen(16)], [[], [], ['garden: busy'], ['garden: busy']]);
  state = 'current';
  assert.deepEqual(seen(17), []);
});

test('the hourly look leaves the roles of a project whose team.json newly sets bypassPermissions as they are, with a warning; a run by hand applies it', () => {
  const h = host({ released: '0.65.19' });
  const g = withGit(h, h.garden);
  const s = hourly(h);
  s.look('2026-12-23T10:00:00Z');
  // on the remote: not taken
  const old = g.head(h.garden.root);
  const next = g.merge(TEAM, g.team((t) => { t.permission_mode = 'bypassPermissions'; }));
  s.look('2026-12-23T11:00:01Z');
  assert.equal(g.head(h.garden.root), old);
  assert.match(s.open(h.garden, 'project-behind').join('\n'), /bypassPermissions/);
  // arrived another way (a pull somebody made): the role folders are not prepared from it
  git(h.garden.root, 'pull', '-q', '--ff-only');
  s.look('2026-12-23T12:00:02Z');
  assert.deepEqual(s.prepared, []);
  assert.match(s.open(h.garden, 'project-held').join('\n'), /newly sets permission_mode bypassPermissions/);
  git(h.garden.root, 'reset', '-q', '--hard', old);
  // nor does a role session's own run, which is routine
  const role = U.upgrade(U.parse([]), { env: { ...GIT_ENV, CLAUDE_CONFIG_DIR: h.config }, cwd: h.base, home: h.base, config: h.config, who: who(h), inRole: true, live: [], run: fakeClaude(h).run, bin: 'fakeclaude', prepare: () => { throw new Error('not here'); }, rootDeps: { ...h.rootDeps, roots: [h.garden.root] } });
  assert.match(role.lines.join('\n'), /^garden: the project folder is left as it is \(\S+\): .*bypassPermissions/m);
  assert.equal(g.head(h.garden.root), old);
  // by hand: brought in, and every folder of it prepared
  const r = go(h, [], fakeClaude(h), { env: { ...GIT_ENV, CLAUDE_CONFIG_DIR: h.config } });
  assert.equal(r.code, 0, r.out);
  assert.equal(g.head(h.garden.root), next);
  assert.equal(r.prepared.filter((p) => p.root === h.garden.root).length, 2);
  // prepare-role wrote the mode into each folder's settings: from then on it is nothing new
  for (const d of Object.values(h.garden.dirs)) { fs.mkdirSync(path.join(d, '.claude'), { recursive: true }); fs.writeFileSync(path.join(d, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { defaultMode: 'bypassPermissions' } })); }
  s.look('2026-12-23T13:00:03Z');
  assert.deepEqual([s.prepared.length, s.open(h.garden, 'project-held')], [2, []]);
});

test('the hourly look: whatever is wrong in one project\'s files holds that project alone, with one warning in it; the others are upgraded and restarted, nothing backs off, and the fix is pulled at the next look', () => {
  const AU = require('./lib/auto-upgrade.js');
  const HOSTS = path.join('.delivery', 'team', 'hosts.json');
  const shape = (change) => (g) => g.merge(TEAM, g.team(change));
  const cases = {
    'a null role': shape((t) => { t.roles.push(null); }),
    'a role that is a string': shape((t) => { t.roles.push('builder'); }),
    'a role with no id': shape((t) => { t.roles.push({}); }),
    'a role whose id is a number': shape((t) => { t.roles.push({ id: 5 }); }),
    'a null instance': shape((t) => { t.roles[0].instances = [null]; }),
    'a project that is no name': shape((t) => { t.project = {}; }),
    'a deleted team.json': (g, h) => { fs.unlinkSync(path.join(h.base, 'garden-work', TEAM)); g.merge('x', 'x'); },
    // read by prepare-role alone, which throws its own words
    'a broken hosts.json': (g, h, s) => { g.merge(HOSTS, '{'); s.refuse = (o) => { try { JSON.parse(fs.readFileSync(path.join(o.projectRoot, HOSTS), 'utf8')); return false; } catch (err) { throw new Error('some words nobody listed'); } }; },
  };
  for (const [name, broken] of Object.entries(cases)) {
    const h = host({ released: '0.65.19' });
    const g = withGit(h, h.garden);
    const good = [fs.readFileSync(path.join(h.garden.root, TEAM), 'utf8'), fs.readFileSync(path.join(h.garden.root, HOSTS), 'utf8')];
    const s = hourly(h);
    s.look('2026-12-23T10:00:00Z');
    broken(g, h, s);
    for (const d of h.all) { h.set(d, '0.65.18'); h.prepared(d, '0.65.18'); }
    s.live = [h.acme.dirs.builder, h.garden.dirs.builder].map((cwd, i) => ({ cwd, sessionId: `s${i}`, status: 'idle', pid: i + 1 }));
    s.loaded = '0.65.18';
    const out = s.look('2026-12-23T11:00:01Z');
    assert.deepEqual(s.prepared.filter((x) => /^acme/.test(x)).sort(), ['acme/builder', 'acme/chief-of-staff'], `${name}: ${out}`);
    assert.deepEqual(s.restarted, ['acme/builder'], `${name}: ${out}`);
    assert.equal(s.open(h.garden, 'project-held').length, 1, `${name}: ${out}`);
    assert.deepEqual(s.open(h.acme, 'upgrade'), [], name);
    // the sessions of the others are restarted at the passes in between too
    s.look('2026-12-23T11:20:01Z');
    assert.deepEqual(s.restarted, ['acme/builder'], name);
    s.look('2026-12-23T12:00:02Z');
    assert.equal(AU.read(s.env, h.base).failures, 0, name);
    const rows = require('./lib/warnings.js').list(h.garden.root).length;
    s.look('2026-12-23T13:00:03Z');
    assert.equal(require('./lib/warnings.js').list(h.garden.root).length, rows, `${name}: said once`);
    if (name === 'a broken hosts.json') g.merge(HOSTS, good[1]); else g.merge(TEAM, good[0]);
    s.look('2026-12-23T14:00:04Z');
    assert.deepEqual(s.prepared.sort(), ['garden/builder', 'garden/product-manager'], name);
    assert.deepEqual(s.open(h.garden, 'project-held'), [], name);
  }
});

test('followProjects: an error while one project is looked at is said of it, and the next project is looked at', () => {
  const r = U.followProjects(['/a/one', '/a/two'], { follow: (dir) => { if (dir === '/a/one') throw new Error('odd'); return { state: 'overlap', why: 'x' }; } });
  assert.deepEqual(r.projects.map((p) => [p.root, p.state, Boolean(p.passing)]), [['/a/one', 'failed', true], ['/a/two', 'overlap', false]]);
  assert.match(r.lines[0], /^one: .*\(odd\)$/);
});

test('no role is started or woken while a team.json that newly sets bypassPermissions waits for a person', () => {
  const h = host({ released: '0.65.19' });
  const TV = require('./lib/team-versions.js');
  const why = () => TV.startProblem(h.garden.root, h.garden.dirs.builder, { config: h.config });
  assert.equal(why(), null);
  teamJson(h.garden.root, (t) => ({ ...t, permission_mode: 'bypassPermissions' }));
  assert.match(why(), /held back: its team\.json newly sets permission_mode bypassPermissions/);
  // the same through a link
  const file = path.join(h.garden.root, TEAM);
  fs.renameSync(file, path.join(h.garden.root, 'cfg.json')); fs.symlinkSync('../../cfg.json', file);
  assert.match(why(), /bypassPermissions/);
  for (const d of Object.values(h.garden.dirs)) { fs.mkdirSync(path.join(d, '.claude'), { recursive: true }); fs.writeFileSync(path.join(d, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { defaultMode: 'bypassPermissions' } })); }
  assert.equal(why(), null, 'applied: every role folder has it');
});

test('the hourly look: a linked worktree on another branch is passed over without a word or a file; a role folder last prepared from one is said with the command that repairs it', () => {
  const h = host({ released: '0.65.19' });
  const g = withGit(h, h.garden);
  const wt = path.join(h.base, 'garden-w1');
  git(h.garden.root, 'worktree', 'add', '-q', '-b', 'w1', wt);
  h.rootDeps.roots.push(wt);
  writeInstalls(h.config, [wt], '0.65.19');
  const s = hourly(h);
  assert.doesNotMatch(s.look('2026-12-23T10:00:00Z'), /garden-w1|held/);
  const now = g.merge('plan.md', 'v2\n');
  assert.doesNotMatch(s.look('2026-12-23T11:00:01Z'), /garden-w1|held/);
  assert.equal(g.head(h.garden.root), now, 'the project itself follows');
  assert.equal(git(wt, 'status', '--porcelain', '--ignored'), '');
  const m = path.join(h.garden.dirs.builder, '.delivery-role.json');
  fs.writeFileSync(m, JSON.stringify({ ...JSON.parse(fs.readFileSync(m, 'utf8')), project_root: wt }));
  s.look('2026-12-23T12:00:02Z');
  assert.match(require('./lib/team-versions.js').roleFolders(h.garden.root).problem, new RegExp(`last prepared from the worktree ${wt}; prepare it again: node \\S+prepare-role\\.js --project ${h.garden.root} --instance builder$`));
  assert.equal(s.open(h.garden, 'project-held').length, 1);
  assert.equal(git(wt, 'status', '--porcelain', '--ignored'), '');
});

test('the watchdog job\'s own warnings about a project are read with the others and never seen by git; one that is still found stays one row, a home path in it or not', () => {
  const Wn = require('./lib/warnings.js');
  const h = host();
  withGit(h, h.garden);
  // not this machine's own home: a build machine's user (`runner`) is a name pii.js leaves as it is
  const home = ['', 'home', 'dana'].join('/');
  const detail = `in the way: ${home}/garden/x`;
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(Wn.resolve(h.garden.root, { bead: null, kinds: ['k'], still: [detail], by: 'watchdog', instance: Wn.JOB, reason: 'gone' }), []);
    Wn.record(h.garden.root, { kind: 'k', detail, raisedBy: 'watchdog', instance: Wn.JOB });
  }
  assert.deepEqual(Wn.list(h.garden.root).map((w) => [w.kind, Boolean(w.acked_by), w.detail.includes(home)]), [['k', false, false]]);
  assert.equal(git(h.garden.root, 'status', '--porcelain', '-uall'), '');
  assert.equal(Wn.resolve(h.garden.root, { bead: null, kinds: ['k'], by: 'watchdog', instance: Wn.JOB, reason: 'gone' }).length, 1);
});

test('the hourly look brings the projects up to date even when the read of the host before it fails', () => {
  const h = host({ released: '0.65.19' });
  const g = withGit(h, h.garden);
  const s = hourly(h);
  const now = g.merge('plan.md', 'v2\n');
  let reads = 0;
  s.read = (o) => { if (reads++ === 0) throw new Error('odd'); return TV.snapshot(o); };
  // the look then goes by the host's own team list
  const file = path.join(h.base, '.config', 'delivery', 'host-teams.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ teams: [h.acme.root, h.garden.root] }));
  assert.doesNotMatch(s.look('2026-12-23T10:00:00Z'), /not checked/);
  assert.equal(g.head(h.garden.root), now);
});

test('the hourly look: a project whose installs hang costs one install, is taken last from then on, and keeps no other project off the release', () => {
  const h = host({ released: '0.65.18' });
  const mine = Object.values(h.acme.dirs);
  const fail = new Set(mine);
  const s = hourly(h, { fail });
  const min = 60e3;
  s.takes = (cwd, verb) => (verb === 'update' && fail.has(cwd) ? 15 * min : 0);
  const order = () => s.fc.calls.splice(0).filter((c) => c.argv[1] === 'update').map((c) => (mine.includes(c.cwd) ? 'acme' : 'garden'));
  h.release('0.65.19');
  s.look('2026-12-23T10:00:00Z');
  assert.deepEqual(order(), ['acme', 'garden', 'garden']);
  assert.equal(s.open(h.acme, 'project-held').length, 1);
  assert.deepEqual([s.open(h.garden, 'project-held'), s.open(h.acme, 'upgrade')], [[], []]);
  h.release('0.65.20');
  s.look('2026-12-23T11:00:01Z');
  assert.deepEqual(order(), ['garden', 'garden', 'acme']);
});

test('the hourly look: when the time runs out the projects that are done are restarted, nothing backs off, and what was said of a project it did not reach stays', () => {
  const AU = require('./lib/auto-upgrade.js');
  const h = host({ released: '0.65.18' });
  const s = hourly(h);
  s.refuse = (o) => o.projectRoot === h.garden.root;
  s.look('2026-12-23T10:00:00Z');
  const said = s.open(h.garden, 'project-held');
  assert.equal(said.length, 1);
  s.refuse = null;
  h.release('0.65.19');
  s.takes = (cwd, verb) => (verb === 'update' ? 11 * 60e3 : 0);
  s.live = [h.acme.dirs.builder, h.garden.dirs.builder].map((cwd, i) => ({ cwd, sessionId: `s${i}`, status: 'idle', pid: i + 1 }));
  s.loaded = '0.65.18';
  const out = s.look('2026-12-23T11:00:01Z');
  assert.deepEqual(s.prepared.sort(), ['acme/builder', 'acme/chief-of-staff'], out);
  assert.deepEqual(s.restarted, ['acme/builder']);
  assert.deepEqual(s.open(h.garden, 'project-held'), said);
  assert.match(s.open(h.acme, 'upgrade').join(), /garden\/\S+: the time budget/);
  const kept = AU.read(s.env, h.base);
  assert.equal(kept.failures, 0);
  assert.deepEqual([kept.held, Object.keys(kept.teams)], [[h.garden.root], [h.acme.root]], 'still held, and its team.json is not counted as applied');
  s.takes = null;
  s.look('2026-12-23T12:00:02Z');
  assert.deepEqual(s.prepared.sort(), ['garden/builder', 'garden/product-manager']);
  assert.deepEqual([s.open(h.garden, 'project-held'), s.open(h.acme, 'upgrade')], [[], []]);
});

test('the hourly look: when the install fails in every project it says the cause is probably the host, and never that the others are on the release', () => {
  const h = host({ released: '0.65.18' });
  const s = hourly(h, { fail: new Set(h.all) });
  h.release('0.65.19');
  const out = s.look('2026-12-23T10:00:00Z');
  assert.match(s.open(h.acme, 'upgrade').join(), /install failed in every project, so the cause is probably this host/);
  assert.doesNotMatch(out, /on the release/);
});

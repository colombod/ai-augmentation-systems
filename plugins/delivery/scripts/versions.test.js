require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const V = require('./versions.js');
const TV = require('./lib/team-versions.js');
const { host } = require('./testing/versions-fixture.js');
const { writeInstalls } = require('./testing/installs.js');

const who = (h) => ({ root: h.acme.root, roleId: 'chief-of-staff', instance: 'chief-of-staff', roleDir: h.acme.dirs['chief-of-staff'] });
const run = (h, argv, extra = {}) => V.main(argv, { who: who(h), config: h.config, live: [], rootDeps: h.rootDeps, env: {}, ...extra });

test('versions.js: every folder of the home project and the product it serves on the released version exits 0', () => {
  const h = host();
  const r = run(h, []);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /released: 0\.65\.19/);
  assert.match(r.out, /All role folders are on 0\.65\.19\./);
  assert.match(r.out, /garden/);
});

test('versions.js: mixed versions are detected, each differing folder is named, and the fix is printed', () => {
  const h = host({ versions: { 'acme/builder': '0.65.17', 'garden/builder': '0.65.14' } });
  const r = run(h, []);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /acme\/builder: installed 0\.65\.17, the host is on 0\.65\.19/);
  assert.match(r.out, /garden\/builder: installed 0\.65\.14, the host is on 0\.65\.19/);
  assert.doesNotMatch(r.out, /acme\/chief-of-staff: installed/);
  assert.match(r.out, /Fix, no terminal needed: node \S+upgrade-teams\.js/);
  const j = JSON.parse(run(h, ['--json']).out);
  assert.equal(j.ok, false);
  assert.equal(j.reference, '0.65.19');
  assert.equal(j.problems.length, 2);
  assert.deepEqual(j.products.find((p) => p.name === 'acme').folders.map((f) => [f.instance, f.installed, f.state]), [['chief-of-staff', '0.65.19', 'current'], ['builder', '0.65.17', 'behind']]);
});

test('versions.js: a folder with no install is named and fails the read', () => {
  const h = host({ versions: { 'garden/product-manager': null } });
  const r = run(h, []);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /garden\/product-manager: no delivery plugin install for \S+garden-team\/product-manager \(local scope\)/);
  // a user-scope install does not count for a folder
  const cfg = JSON.parse(fs.readFileSync(path.join(h.config, 'plugins', 'installed_plugins.json'), 'utf8'));
  cfg.plugins['delivery@ai-augmentation-systems'].push({ scope: 'user', version: '0.65.19', installPath: '/x' });
  fs.writeFileSync(path.join(h.config, 'plugins', 'installed_plugins.json'), JSON.stringify(cfg));
  assert.equal(run(h, []).code, 1);
});

test('versions.js: a release newer than every folder fails the read, and all folders behind it are named', () => {
  const h = host({ released: '0.65.19' });
  h.release('0.65.20');
  const r = run(h, []);
  assert.equal(r.code, 1);
  assert.equal(r.out.match(/installed 0\.65\.19, the host is on 0\.65\.20/g).length, h.all.length);
});

test('versions.js: the release that cannot be read, or an unreadable install record, fails closed', () => {
  const h = host();
  fs.rmSync(path.join(h.config, 'plugins', 'known_marketplaces.json'));
  fs.rmSync(path.join(h.config, 'plugins', 'marketplaces'), { recursive: true });
  const r = run(h, []);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /the released version cannot be read/);
  const h2 = host();
  fs.writeFileSync(path.join(h2.config, 'plugins', 'installed_plugins.json'), '{ not json');
  assert.equal(run(h2, []).code, 1);
});

test('versions.js: a running session that loaded an older version is reported as restarting when idle, busy or idle; one that loaded the release is not', () => {
  const h = host();
  const live = [
    { sessionId: 's1', cwd: h.acme.dirs.builder, status: 'busy', pid: 11 },
    { sessionId: 's2', cwd: h.garden.dirs['product-manager'], status: 'idle', pid: 12 },
    { sessionId: 's3', cwd: h.garden.dirs.builder, status: 'idle', pid: 13 },
  ];
  const loadedOf = (f) => (f.instance === 'builder' && f.dir === h.garden.dirs.builder ? '0.65.19' : f.instance === 'builder' ? '0.65.18' : f.instance === 'product-manager' ? '0.65.17' : null);
  const r = run(h, [], { live, loadedOf });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /acme\/builder: the running session loaded 0\.65\.18, not 0\.65\.19: restarts when idle \(it is busy now\)/);
  assert.match(r.out, /garden\/product-manager: the running session loaded 0\.65\.17, not 0\.65\.19: restarts when idle$/m);
  assert.doesNotMatch(r.out, /garden\/builder: the running/);
  // sessions that cannot be listed are said, not guessed
  const none = run(h, [], { live: null });
  assert.equal(none.code, 0);
  assert.match(none.out, /could not be listed/);
});

function otherProduct(h, version) {
  const other = path.join(h.base, 'elsewhere');
  fs.mkdirSync(path.join(other, '.delivery', 'team'), { recursive: true });
  fs.writeFileSync(path.join(other, '.delivery', 'team', 'team.json'), JSON.stringify({ project: 'elsewhere', prefix: 'e', roles: [{ id: 'chief-of-staff', brief: 'delivery/chief-of-staff', host: 'pc', model: 'opus' }] }));
  const od = path.join(h.base, 'elsewhere-team', 'chief-of-staff');
  fs.mkdirSync(od, { recursive: true });
  fs.writeFileSync(path.join(od, '.delivery-role.json'), JSON.stringify({ instance: 'chief-of-staff', role: 'chief-of-staff', project_root: other, prepared_with: version }));
  writeInstalls(h.config, [od], version);
  return { other, od };
}

test('versions.js: the whole host is read with no flags, including a product found only through the install record; --project narrows and says so', () => {
  const h = host();
  const { other } = otherProduct(h, '0.65.13');
  // the host team list names only the home project and the product it serves
  const r = run(h, []);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /elsewhere\/chief-of-staff: installed 0\.65\.13/);
  assert.doesNotMatch(r.out, /NARROWED/);
  assert.equal(run(h, ['--all-products']).code, 1);
  const one = run(h, ['--project', h.garden.root]);
  assert.equal(one.code, 0, one.out);
  assert.match(one.out, /NARROWED/);
  assert.doesNotMatch(one.out, /acme \(/);
  assert.equal(run(h, ['--bogus']).code, 2);
  void other;
});

test('versions.js: a served product whose folders are on an older release fails the read from the serving Chief of Staff, with no flags', () => {
  const h = host({ released: '0.65.20', versions: Object.fromEntries(['product-manager', 'builder'].map((i) => [`garden/${i}`, '0.65.17'])) });
  const r = run(h, []);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /garden\/product-manager: installed 0\.65\.17, the host is on 0\.65\.20/);
  assert.match(r.out, /garden\/builder: installed 0\.65\.17/);
});

test('versions.js: a listed folder that is gone is a stale record (reported, not a failure); a folder whose project cannot be resolved fails with its path', () => {
  const h = host();
  const gone = path.join(h.base, 'gone-team', 'builder');
  writeInstalls(h.config, [gone], '0.65.17');
  // writeInstalls replaces; add the real folders back beside the gone one
  const rec = JSON.parse(fs.readFileSync(path.join(h.config, 'plugins', 'installed_plugins.json'), 'utf8'));
  writeInstalls(h.config, h.all, '0.65.19');
  const rec2 = JSON.parse(fs.readFileSync(path.join(h.config, 'plugins', 'installed_plugins.json'), 'utf8'));
  rec2.plugins['delivery@ai-augmentation-systems'].push(rec.plugins['delivery@ai-augmentation-systems'][0]);
  fs.writeFileSync(path.join(h.config, 'plugins', 'installed_plugins.json'), JSON.stringify(rec2));
  const stale = run(h, []);
  assert.equal(stale.code, 0, stale.out);
  assert.match(stale.out, /stale/i);
  assert.match(stale.out, /gone-team\/builder/);
  // a folder that exists but has no role marker
  const lost = path.join(h.base, 'lost-team', 'builder');
  fs.mkdirSync(lost, { recursive: true });
  rec2.plugins['delivery@ai-augmentation-systems'].push({ ...rec.plugins['delivery@ai-augmentation-systems'][0], projectPath: lost });
  fs.writeFileSync(path.join(h.config, 'plugins', 'installed_plugins.json'), JSON.stringify(rec2));
  const bad = run(h, []);
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /lost-team\/builder: listed in the install record, and/);
});

test('versions.js: a folder prepared with another version than the one installed fails the read (a failed prepare is visible)', () => {
  const h = host({ released: '0.65.20' });
  h.prepared(h.acme.dirs.builder, '0.65.18');
  const r = run(h, []);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /acme\/builder: .*prepared with 0\.65\.18/);
  h.prepared(h.acme.dirs.builder, '0.65.20');
  assert.equal(run(h, []).code, 0);
});

test('versions.js: a session served by a systemd unit that loaded an older version fails the read and names the restart command', () => {
  const h = host({ released: '0.65.20' });
  const r = run(h, [], { live: [{ sessionId: 's1', cwd: h.acme.dirs.builder, status: 'idle', pid: 1 }], loadedOf: () => '0.65.18', unitOf: () => 'delivery-acme-builder.service' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /systemctl --user restart delivery-acme-builder\.service/);
});

test('startProblem: a folder on a different version than the team\'s newest, with no install, or with an unreadable record is held, with the fix', () => {
  const h = host({ versions: { 'acme/builder': '0.65.17' } });
  const dir = h.acme.dirs.builder;
  const p = TV.startProblem(h.acme.root, dir, { config: h.config });
  assert.match(p, /has the delivery plugin 0\.65\.17 while the team's newest install is 0\.65\.19/);
  assert.match(p, /upgrade-teams\.js --project \S+acme/);
  assert.equal(TV.startProblem(h.acme.root, h.acme.dirs['chief-of-staff'], { config: h.config }), null, 'the folder on the newest version starts');
  h.set(dir, '0.65.19');
  assert.equal(TV.startProblem(h.acme.root, dir, { config: h.config }), null, 'aligned again');
  writeInstalls(h.config, [dir], { [dir]: null });
  assert.match(TV.startProblem(h.acme.root, dir, { config: h.config }), /not installed for \S+builder \(local scope\)/);
  fs.writeFileSync(path.join(h.config, 'plugins', 'installed_plugins.json'), 'garbage');
  assert.match(TV.startProblem(h.acme.root, dir, { config: h.config }), /install record cannot be read/);
  const missingTeam = path.join(h.base, 'nope');
  assert.match(TV.startProblem(missingTeam, dir, { config: h.config }), /cannot be read/);
});

function projectFolderHost(h, version) {
  // the quickstart installs the plugin in the project root itself: no role marker there
  const rec = JSON.parse(fs.readFileSync(path.join(h.config, 'plugins', 'installed_plugins.json'), 'utf8'));
  rec.plugins['delivery@ai-augmentation-systems'].push({ scope: 'local', projectPath: h.acme.root, version, installPath: `/cache/${version}`, lastUpdated: 'x' });
  fs.writeFileSync(path.join(h.config, 'plugins', 'installed_plugins.json'), JSON.stringify(rec));
}

test('versions.js: a plugin installed in a project root is a project folder of that project, counted like any other, with no prepared-with check', () => {
  const h = host({ released: '0.65.20' });
  projectFolderHost(h, '0.65.17');
  const r = run(h, []);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /\(project folder\)\s+behind\s+installed 0\.65\.17/);
  assert.match(r.out, /acme\/\(project folder\): installed 0\.65\.17, the host is on 0\.65\.20/);
  assert.doesNotMatch(r.out, /project folder.*holds no role marker/);
  const h2 = host({ released: '0.65.20' });
  projectFolderHost(h2, '0.65.20');
  const ok = run(h2, []);
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /\(project folder\)\s+current/);
});

test('versions.js: a recorded folder that is neither a role folder nor a project root fails with its path and the command that removes that install', () => {
  const h = host();
  const lost = path.join(h.base, 'scratch');
  fs.mkdirSync(lost, { recursive: true });
  const rec = JSON.parse(fs.readFileSync(path.join(h.config, 'plugins', 'installed_plugins.json'), 'utf8'));
  rec.plugins['delivery@ai-augmentation-systems'].push({ scope: 'local', projectPath: lost, version: '0.65.19', installPath: '/c', lastUpdated: 'x' });
  fs.writeFileSync(path.join(h.config, 'plugins', 'installed_plugins.json'), JSON.stringify(rec));
  const r = run(h, []);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, new RegExp(`${lost}: listed in the install record, and it is neither a role folder .* nor a project folder`));
  assert.match(r.out, new RegExp(`cd ${lost} && claude plugin uninstall delivery@ai-augmentation-systems --scope local`));
});

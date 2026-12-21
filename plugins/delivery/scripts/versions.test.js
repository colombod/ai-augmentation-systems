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

test('versions.js: only the home project and what it serves by default; --all-products reaches another product; --project one', () => {
  const h = host();
  const other = path.join(h.base, 'elsewhere');
  fs.mkdirSync(path.join(other, '.delivery', 'team'), { recursive: true });
  fs.writeFileSync(path.join(other, '.delivery', 'team', 'team.json'), JSON.stringify({ project: 'elsewhere', prefix: 'e', roles: [{ id: 'chief-of-staff', brief: 'delivery/chief-of-staff', host: 'pc', model: 'opus' }] }));
  const od = path.join(h.base, 'elsewhere-team', 'chief-of-staff');
  fs.mkdirSync(od, { recursive: true });
  fs.writeFileSync(path.join(od, '.delivery-role.json'), '{}');
  writeInstalls(h.config, [od], '0.65.13');
  const deps = { ...h.rootDeps, roots: [...h.rootDeps.roots, other] };
  assert.equal(run(h, [], { rootDeps: deps }).code, 0, 'a product this one does not serve is not read by default');
  const all = run(h, ['--all-products'], { rootDeps: deps });
  assert.equal(all.code, 1);
  assert.match(all.out, /elsewhere\/chief-of-staff: installed 0\.65\.13/);
  assert.match(run(h, ['--project', other], { rootDeps: deps }).out, /is not a product .* serves/);
  const one = run(h, ['--project', h.garden.root], { rootDeps: deps });
  assert.equal(one.code, 0, one.out);
  assert.doesNotMatch(one.out, /acme \(/);
  assert.equal(run(h, ['--bogus']).code, 2);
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

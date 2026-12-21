// scripts/testing/versions-fixture.js — a host with a home project and a served product, each with prepared role
// folders, a Claude configuration directory that records the delivery plugin installed per folder (local scope), and
// a marketplace that releases one version, for the tests of versions.js, upgrade-teams.js and the version gate.
// Everything is under one scratch directory; nothing real is read or run. Never used in production.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeInstalls, writeMarketplace } = require('./installs.js');

// roles: the home project's instances; the served product holds a retired Chief of Staff served by the home project
function host({ released = '0.65.19', home = ['chief-of-staff', 'builder'], served = ['product-manager', 'builder'], versions = {} } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'versions-'));
  const config = path.join(base, 'claude-config');
  const product = (name, ids, servedBy) => {
    const root = path.join(base, name);
    fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
    const roles = ids.map((id) => ({ id, brief: `delivery/${id}`, host: 'pc', model: 'sonnet' }));
    if (servedBy) roles.unshift({ id: 'chief-of-staff', brief: 'delivery/chief-of-staff', host: 'pc', model: 'opus', retired: true, served_by: servedBy });
    fs.writeFileSync(path.join(root, '.delivery', 'team', 'team.json'), JSON.stringify({ project: name, prefix: name, roles }));
    fs.writeFileSync(path.join(root, '.delivery', 'team', 'hosts.json'), JSON.stringify({ pc: { kind: 'linux', bd: 'native' } }));
    const dirs = {};
    for (const id of ids) {
      const d = path.join(base, `${name}-team`, id);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, '.delivery-role.json'), JSON.stringify({ instance: id, role: id, project_root: root }));
      dirs[id] = d;
    }
    return { root, dirs, name };
  };
  const a = product('acme', home);
  const g = product('garden', served, a.root);
  const all = [...Object.values(a.dirs), ...Object.values(g.dirs)];
  // versions: { 'acme/builder': '0.65.17', 'garden/product-manager': null }; every other folder is at `released`
  const byDir = {};
  for (const [name, p] of [['acme', a], ['garden', g]]) for (const [id, d] of Object.entries(p.dirs)) byDir[d] = `${name}/${id}` in versions ? versions[`${name}/${id}`] : released;
  writeInstalls(config, all, byDir);
  // each folder was last prepared with the version installed for it (what prepare-role records in its marker)
  for (const d of all) {
    const f = path.join(d, '.delivery-role.json');
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), prepared_with: byDir[d] || null }));
  }
  writeMarketplace(config, released);
  // the committed manifest the served-by check reads, in place of git
  const gitShow = (r) => fs.readFileSync(path.join(r, '.delivery', 'team', 'team.json'), 'utf8');
  const rootDeps = { roots: [a.root, g.root], gitShow };
  return { base, config, acme: a, garden: g, rootDeps, all, prepared: (dir, v) => { const f = path.join(dir, '.delivery-role.json'); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), prepared_with: v })); }, set: (dir, v) => writeInstalls(config, [dir], v), release: (v) => writeMarketplace(config, v) };
}

module.exports = { host };

// scripts/testing/installs.js — a Claude configuration directory's record of the delivery plugin installed for
// role folders (plugins/installed_plugins.json, local scope), for tests: the version gate (lib/team-versions.js)
// reads it before a role session is started or woken. Writes only under the directory it is given.
const fs = require('fs');
const path = require('path');
const KEY = 'delivery@ai-augmentation-systems';

// dirs: the role folders; version: one version for all, or { <dir>: version } (a dir mapped to null has none).
// Adds to what the file already holds, so a test can call it again for more folders.
function writeInstalls(config, dirs, version = '0.65.18') {
  const file = path.join(config, 'plugins', 'installed_plugins.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let j = { version: 2, plugins: {} };
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { /* a new file */ }
  const list = (j.plugins[KEY] || []).filter((e) => !dirs.includes(e.projectPath));
  for (const d of dirs) {
    const v = typeof version === 'object' && version !== null ? version[d] : version;
    if (v) list.push({ scope: 'local', projectPath: d, version: v, installPath: path.join(config, 'plugins', 'cache', 'ai-augmentation-systems', 'delivery', v), lastUpdated: '2026-01-01T00:00:00.000Z' });
  }
  j.plugins[KEY] = list;
  fs.writeFileSync(file, JSON.stringify(j, null, 2));
  return file;
}

// a marketplace the config directory knows, whose catalog lists the delivery plugin at `version`
function writeMarketplace(config, version) {
  const loc = path.join(config, 'plugins', 'marketplaces', 'ai-augmentation-systems');
  fs.mkdirSync(path.join(loc, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(loc, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'ai-augmentation-systems', plugins: [{ name: 'delivery', version, source: './plugins/delivery' }] }));
  const kf = path.join(config, 'plugins', 'known_marketplaces.json');
  let k = {};
  try { k = JSON.parse(fs.readFileSync(kf, 'utf8')); } catch (err) { k = {}; }
  k['ai-augmentation-systems'] = { source: { source: 'github', repo: 'example/marketplace' }, installLocation: loc };
  fs.writeFileSync(kf, JSON.stringify(k, null, 2));
  return loc;
}

module.exports = { writeInstalls, writeMarketplace, KEY };

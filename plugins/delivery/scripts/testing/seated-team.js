// scripts/testing/seated-team.js — a project with its role folders where prepare-role puts them, for the tests of
// which session runs a command (lib/session-identity.js): <base>/<name> holds .delivery/team/team.json (the
// fixture's, named <name>), and <base>/<name>-team/<instance> each role's marker and settings. Everything is under
// one scratch directory. Never used in production.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const FIXTURE = path.join(__dirname, 'manifest');
const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1' };

// name: the team's name (team.json project); base: where it goes (a new scratch directory when left out);
// hostManager: team.json also names a host-manager role; servedBy: written as served_by on the chief-of-staff
// role; settingsEnv: (instance) -> the env block of that role folder's .claude/settings.local.json;
// commit: the project is a git repository with its manifest committed
// -> { base, name, root, teamDir, dir(instance), marker(instance), setMarker(instance, object) }
function seatedTeam(name = 'example', { base = fs.mkdtempSync(path.join(os.tmpdir(), 'seated-')), hostManager = false, servedBy = null, settingsEnv = null, commit = false } = {}) {
  const root = path.join(base, name);
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  const team = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'team.json'), 'utf8'));
  team.project = name;
  if (hostManager) team.roles.push({ id: 'host-manager', brief: 'delivery/host-manager', host: 'pc', model: 'sonnet' });
  if (servedBy) team.roles = team.roles.map((r) => (r.id === 'chief-of-staff' ? { ...r, retired: true, served_by: servedBy } : r));
  fs.writeFileSync(path.join(root, '.delivery', 'team', 'team.json'), JSON.stringify(team, null, 2));
  fs.copyFileSync(path.join(FIXTURE, 'hosts.json'), path.join(root, '.delivery', 'team', 'hosts.json'));
  if (commit) for (const a of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'team']]) spawnSync('git', ['-C', root, ...a], { env: { ...process.env, ...GIT_ENV } });
  const teamDir = path.join(base, `${name}-team`);
  const markerFile = (instance) => path.join(teamDir, instance, '.delivery-role.json');
  const dir = (instance) => {
    const d = path.join(teamDir, instance);
    if (!fs.existsSync(markerFile(instance))) {
      fs.mkdirSync(path.join(d, '.claude'), { recursive: true });
      fs.writeFileSync(markerFile(instance), JSON.stringify({ instance, role: instance.replace(/-\d+$/, ''), project_root: root, actor: `dev@pc/${instance}` }));
      if (settingsEnv) fs.writeFileSync(path.join(d, '.claude', 'settings.local.json'), JSON.stringify({ env: settingsEnv(instance, d) }));
    }
    return d;
  };
  return { base, name, root, teamDir, dir, marker: (instance) => { dir(instance); return JSON.parse(fs.readFileSync(markerFile(instance), 'utf8')); }, setMarker: (instance, m) => { dir(instance); fs.writeFileSync(markerFile(instance), JSON.stringify(m)); } };
}

module.exports = { seatedTeam, GIT_ENV };

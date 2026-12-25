// scripts/team-versions.test.js — the version a running session loaded is read from the folder's install history
// at the time its process began, never from the roster's months-old record (0.65.22, N2).
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const TV = require('./lib/team-versions.js');
const PV = require('./lib/plugin-version.js');

function folder(history) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-'));
  fs.writeFileSync(path.join(dir, '.delivery-role.json'), JSON.stringify({ instance: 'chief-of-staff', prepared_with: '0.65.21', plugin_installs: history }));
  return dir;
}
function config(dir, version, updatedAt) {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'tvc-'));
  fs.mkdirSync(path.join(cfg, 'plugins'));
  fs.writeFileSync(path.join(cfg, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'delivery@ai-augmentation-systems': [{ scope: 'local', projectPath: dir, version, lastUpdated: new Date(updatedAt).toISOString() }] } }));
  return cfg;
}
const T = (s) => Date.parse(s);

test('a process started between install N and install N+1 reads N; one started after N+1 reads N+1; one before any recorded install is older, not recorded', () => {
  const dir = folder([{ version: '0.65.19', at: '2026-12-10T08:00:00Z' }, { version: '0.65.20', at: '2026-12-15T07:00:00Z' }, { version: '0.65.21', at: '2026-12-21T09:00:00Z' }]);
  const cfg = config(dir, '0.65.21', T('2026-12-21T09:00:00Z'));
  const read = TV.loadedVersion(cfg, { loadedInstalled: () => false });
  const at = (iso) => read({ dir }, { pid: 1, startedAt: T(iso) }, '0.65.21');
  assert.equal(at('2026-12-21T03:32:22Z'), '0.65.20', 'started 03:32 on the 21st: 0.65.20 was in force, though the roster says 0.62.0');
  assert.equal(at('2026-12-12T00:00:00Z'), '0.65.19');
  assert.equal(at('2026-12-21T10:00:00Z'), '0.65.21');
  assert.equal(at('2026-12-01T00:00:00Z'), PV.OLDER_UNRECORDED, 'before the first recorded install, and before the current one');
  assert.equal(TV.loadedText(PV.OLDER_UNRECORDED), 'an older version (not recorded)');
});

test('a session runs the older of the install and the preparation in force when it began', () => {
  const first = { version: '0.65.20', at: '2026-12-15T07:00:00Z', prepared: '2026-12-15T07:01:00Z' };
  const cfgOf = (dir) => config(dir, '0.65.21', T('2026-12-21T09:00:00Z'));
  const at = (dir, iso) => TV.loadedVersion(cfgOf(dir), { loadedInstalled: () => true })({ dir }, { pid: 1, startedAt: T(iso) }, '0.65.21');
  // installed, not prepared yet
  const before = folder([first]);
  assert.equal(at(before, '2026-12-21T09:30:00Z'), '0.65.20');
  // prepared an hour after the install
  const after = folder([first, { version: '0.65.21', at: '2026-12-21T09:00:00Z', prepared: '2026-12-21T10:00:00Z' }]);
  assert.equal(at(after, '2026-12-21T09:30:00Z'), '0.65.20', 'installed and not yet prepared when it began');
  assert.equal(at(after, '2026-12-21T10:00:01Z'), '0.65.21');
  assert.equal(at(folder([{ ...first, prepared: '2026-12-15T08:00:00Z' }]), '2026-12-15T07:30:00Z'), PV.OLDER_UNRECORDED, 'before the first preparation on record');
  // put back on an older version and prepared for the newer one: the install is the older
  const back = folder([{ version: '0.65.22', at: '2026-12-20T09:00:00Z', prepared: '2026-12-20T09:00:00Z' }]);
  assert.equal(at(back, '2026-12-21T09:30:00Z'), '0.65.21');
  // no history: what the folder is prepared with bounds it
  const none = folder([]);
  fs.writeFileSync(path.join(none, '.delivery-role.json'), JSON.stringify({ instance: 'chief-of-staff', prepared_with: '0.65.20' }));
  assert.equal(at(none, '2026-12-21T09:30:00Z'), '0.65.20');
});

test('with no history: began after the install is the installed version, began before it is an older one not recorded, and nothing to go by is not known', () => {
  const dir = folder([]);
  const cfg = config(dir, '0.65.21', T('2026-12-21T09:00:00Z'));
  const read = (startedAt, loadedInstalled = () => false) => TV.loadedVersion(cfg, { loadedInstalled })({ dir }, { pid: 1, startedAt }, '0.65.21');
  assert.equal(read(T('2026-12-21T03:00:00Z')), PV.OLDER_UNRECORDED);
  assert.equal(read(T('2026-12-21T10:00:00Z'), () => true), '0.65.21');
  assert.equal(TV.loadedVersion(path.join(cfg, 'none'), { loadedInstalled: () => false })({ dir }, { pid: 1 }, '0.65.21'), null);
});

test('a snapshot names an old session by what is known: "an older version (not recorded)", and counts it as old', () => {
  const dir = folder([]);
  const cfg = config(dir, '0.65.21', T('2026-12-21T09:00:00Z'));
  const read = TV.loadedVersion(cfg, { loadedInstalled: () => false });
  assert.equal(read({ dir }, { pid: 1, startedAt: T('2026-12-21T03:32:22Z') }, '0.65.21'), PV.OLDER_UNRECORDED);
  assert.equal(TV.installHistory(folder([{ version: '0.65.20', at: 'bad' }, { version: '0.65.19', at: '2026-12-10T08:00:00Z' }])).length, 1, 'an entry without a time is no entry');
});

test('prepare-role records one history entry per version a folder is prepared on, with the install\'s time, and not again for the same version', () => {
  const { prepareRole } = require('./prepare-role.js');
  const { execFileSync } = require('child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-'));
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  for (const f of ['team.json', 'hosts.json']) fs.copyFileSync(path.join(__dirname, 'testing', 'manifest', f), path.join(root, '.delivery', 'team', f));
  const g = (...a) => execFileSync('git', ['-C', root, ...a], { stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
  g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'i');
  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const dir = path.join(teamDir, 'chief-of-staff');
  const version = PV.runningVersion();
  const installedAt = Date.now() - 3 * 3600e3;
  const cfg = config(dir, version, installedAt);
  const env = { ...process.env, CLAUDE_CONFIG_DIR: cfg };
  const prep = () => prepareRole({ projectRoot: root, instance: 'chief-of-staff', teamDir, pluginRoot: path.join(__dirname, '..'), user: 'tester', env });
  prep();
  const history = () => TV.installHistory(dir);
  const [h1] = history();
  assert.deepEqual([h1.version, h1.at], [version, new Date(installedAt).toISOString()]);
  assert.ok(Date.parse(h1.prepared) > installedAt + 2 * 3600e3, 'and the time of the preparation');
  prep();
  assert.equal(history().length, 1, 'the same version prepared again adds nothing');
  const m = JSON.parse(fs.readFileSync(path.join(dir, '.delivery-role.json'), 'utf8'));
  const again = (over) => { fs.writeFileSync(path.join(dir, '.delivery-role.json'), JSON.stringify({ ...m, ...over })); prep(); return history(); };
  const h2 = again({ prepared_with: '0.0.1', plugin_installs: [{ version: '0.0.1', at: '2026-01-01T00:00:00Z' }] });
  assert.deepEqual(h2.map((h) => [h.version, Boolean(h.prepared)]), [['0.0.1', false], [version, true]]);
  // a folder prepared with this version already, by one that kept no history: this preparation changed nothing
  assert.deepEqual(again({ plugin_installs: undefined }).map((h) => [h.version, Boolean(h.prepared)]), [[version, false]]);
});

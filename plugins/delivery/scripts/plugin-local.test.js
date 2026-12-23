'use strict';
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { plan, main, testBin } = require('./plugin-local.js');

// a project, its <project>-team directory with one role folder, and a served product's
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-local-'));
const mk = (name, served) => {
  const root = path.join(base, name);
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  fs.writeFileSync(path.join(root, '.delivery', 'team', 'team.json'), JSON.stringify({ project: name, prefix: `${name}-`, roles: [{ id: 'chief-of-staff', brief: 'delivery/chief-of-staff', host: 'h', model: 'opus', ...(served ? { retired: true, served_by: served } : {}) }] }));
  fs.writeFileSync(path.join(root, '.delivery', 'team', 'hosts.json'), JSON.stringify({ h: { kind: 'linux', bd: 'native' } }));
  const roleDir = path.join(base, `${name}-team`, 'builder-1');
  fs.mkdirSync(roleDir, { recursive: true });
  fs.writeFileSync(path.join(roleDir, '.delivery-role.json'), JSON.stringify({ instance: 'builder-1', project_root: root }));
  return { root, roleDir };
};
const home = mk('home');
const served = mk('garden', home.root);
const other = mk('stranger');
const env = { DELIVERY_PROJECT_ROOT: home.root, DELIVERY_ROLE_DIR: path.join(base, 'home-team', 'chief-of-staff') };
fs.mkdirSync(env.DELIVERY_ROLE_DIR, { recursive: true });
// the Chief of Staff's own folder, prepared: main judges the session above the command (lib/session-identity.js)
fs.writeFileSync(path.join(env.DELIVERY_ROLE_DIR, '.delivery-role.json'), JSON.stringify({ instance: 'chief-of-staff', role: 'chief-of-staff', project_root: home.root }));
const FP = require('./testing/fake-procs.js');
const asCos = FP.inSession(env.DELIVERY_ROLE_DIR);
const ARGV = (v) => ['plugin', v, 'delivery@ai-augmentation-systems', '--scope', 'local'];

test('plugin-local: install and update always carry --scope local for delivery@ai-augmentation-systems', () => {
  for (const verb of ['install', 'update']) {
    assert.deepEqual(plan([verb], env.DELIVERY_ROLE_DIR, env).argv, ARGV(verb));
    assert.deepEqual(plan([verb, '--dir', home.roleDir, '--scope', 'local'], '/', env).argv, ARGV(verb));
    assert.deepEqual(plan([verb, '-s', 'local', '--dir', served.roleDir], '/', env).argv, ARGV(verb));
  }
});

test('plugin-local: refuses every other scope, verb and argument', () => {
  for (const a of [['install', '--scope', 'user'], ['install', '-s', 'user'], ['update', '--scope=user'], ['install', '--scope', 'project'], ['install', '--scope'], ['enable'], ['install', 'other@m'], [], ['install', '--dir']]) {
    assert.ok(plan(a, env.DELIVERY_ROLE_DIR, env).error, JSON.stringify(a));
  }
});

test('plugin-local: --dir is the caller\'s own folder, a role folder of its project, or of a product it serves; anything else is refused', () => {
  assert.ok(!plan(['install', '--dir', env.DELIVERY_ROLE_DIR], '/', env).error);
  assert.match(plan(['install', '--dir', other.roleDir], '/', env).error, /neither yours nor one you serve/);
  assert.match(plan(['install', '--dir', os.homedir()], '/', env).error, /not a role folder/);
  assert.ok(!plan(['install', '--dir', home.root], '/', env).error, 'the project root is a project folder');
  assert.match(plan(['install', '--dir', '/'], '/', env).error, /not a role folder/);
  assert.match(plan(['install', '--dir', home.roleDir], '/', {}).error, /not in a delivery role session/);
  // a marked folder that is not under a <project>-team directory
  const loose = path.join(base, 'loose'); fs.mkdirSync(loose);
  fs.writeFileSync(path.join(loose, '.delivery-role.json'), JSON.stringify({ project_root: home.root }));
  assert.match(plan(['install', '--dir', loose], '/', env).error, /not under a <project>-team/);
});

test('plugin-local: the claude binary comes from DELIVERY_CLAUDE_BIN only under node --test; CLAUDE_BIN is ignored', () => {
  assert.equal(testBin({ NODE_TEST_CONTEXT: 'child-v8', DELIVERY_CLAUDE_BIN: '/fake/claude' }), '/fake/claude');
  assert.equal(testBin({ DELIVERY_CLAUDE_BIN: '/fake/claude' }), 'claude');
  assert.equal(testBin({ NODE_TEST_CONTEXT: 'child-v8', CLAUDE_BIN: '/fake/claude' }), 'claude');
});

test('plugin-local: runs claude with the planned argv in the folder (fake claude), prints what it ran, refuses without running', () => {
  const calls = [];
  const lines = [];
  const code = main(['install', '--dir', home.roleDir], { env, procs: asCos, bin: 'fakeclaude', run: (b, a, o) => { calls.push([b, a, o.cwd]); return { status: 0 }; }, out: (s) => lines.push(s), err: (s) => lines.push(s) });
  assert.equal(code, 0);
  assert.deepEqual(calls, [['fakeclaude', ARGV('install'), home.roleDir]]);
  assert.match(lines[0], /fakeclaude plugin install delivery@ai-augmentation-systems --scope local/);
  for (const a of [['install', '--scope', 'user'], ['install', '--dir', other.roleDir]]) {
    assert.equal(main(a, { env, procs: asCos, run: () => { throw new Error('must not run'); }, err: (s) => lines.push(s) }), 2);
  }
});

// 0.65.24: the folders main may install into are judged for the session that runs it, never for the role variables
// on the command: another team's Chief of Staff naming this project's folder and variables, a session in no role
// folder with them, and no session at all are each refused; the session's own team is still allowed.
test('plugin-local: the role variables on the command are not the caller: they are rebuilt from the session above, or dropped', () => {
  const strangerCos = path.join(base, 'stranger-team', 'chief-of-staff');
  fs.mkdirSync(strangerCos, { recursive: true });
  fs.writeFileSync(path.join(strangerCos, '.delivery-role.json'), JSON.stringify({ instance: 'chief-of-staff', role: 'chief-of-staff', project_root: other.root }));
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-local-plain-'));
  const claims = { ...env, DELIVERY_ROLE: 'chief-of-staff', DELIVERY_ROLE_ID: 'chief-of-staff' };
  const never = () => { throw new Error('must not run'); };
  for (const [what, procs, want] of [
    ['another team\'s Chief of Staff', FP.inSession(strangerCos, { cmdCwd: env.DELIVERY_ROLE_DIR }), /neither yours nor one you serve/],
    ['a session in no role folder', FP.tree([{ comm: 'node', cwd: env.DELIVERY_ROLE_DIR }, { comm: 'bash', cwd: env.DELIVERY_ROLE_DIR }, FP.claude(plain)]), /not in a delivery role session/],
    ['no session', FP.noSession(), /not in a delivery role session/],
  ]) {
    const said = [];
    assert.equal(main(['install', '--dir', home.roleDir], { env: claims, procs, cwd: env.DELIVERY_ROLE_DIR, run: never, err: (l) => said.push(l) }), 2, what);
    assert.match(said.join('\n'), want, what);
  }
  // the home team's own Chief of Staff, with every role variable on its command blank: its own folders
  const calls = [];
  assert.equal(main(['install', '--dir', home.roleDir], { env: { DELIVERY_ROLE: '', DELIVERY_ROLE_DIR: '', DELIVERY_PROJECT_ROOT: '' }, procs: asCos, bin: 'fakeclaude', run: (b, a, o) => { calls.push(o.cwd); return { status: 0 }; }, out: () => {} }), 0);
  assert.deepEqual(calls, [home.roleDir]);
});

test('plugin-local: refreshMarketplace runs `plugin marketplace update` for the plugin\'s marketplace only, and says why when it fails', () => {
  const calls = [];
  assert.deepEqual(require('./plugin-local.js').refreshMarketplace({ bin: 'fakeclaude', run: (b, a) => { calls.push([b, a]); return { status: 0 }; } }), { ok: true, said: '' });
  assert.deepEqual(calls, [['fakeclaude', ['plugin', 'marketplace', 'update', 'ai-augmentation-systems']]]);
  const bad = require('./plugin-local.js').refreshMarketplace({ bin: 'fakeclaude', run: () => ({ status: 1, stderr: 'offline\nmore' }) });
  assert.equal(bad.ok, false);
  assert.match(bad.why, /exit 1.*offline/);
});

test('plugin-local: the host manager may install into a role folder of a project its host\'s team list names, and no other', () => {
  const xdg = fs.mkdtempSync(path.join(os.tmpdir(), 'xdg-'));
  fs.mkdirSync(path.join(xdg, 'delivery'));
  const hmEnv = { DELIVERY_ROLE: 'host-manager', DELIVERY_ROLE_ID: 'host-manager', DELIVERY_PROJECT_ROOT: home.root, DELIVERY_ROLE_DIR: env.DELIVERY_ROLE_DIR, XDG_CONFIG_HOME: xdg, HOME: xdg };
  assert.match(plan(['install', '--dir', other.roleDir], '/', hmEnv).error, /neither yours nor one you serve/);
  fs.writeFileSync(path.join(xdg, 'delivery', 'host-teams.json'), JSON.stringify({ teams: [other.root] }));
  assert.deepEqual(plan(['update', '--dir', other.roleDir], '/', hmEnv).argv, ARGV('update'));
  // a Chief of Staff is not helped by the list
  assert.match(plan(['install', '--dir', other.roleDir], '/', { ...hmEnv, DELIVERY_ROLE: 'chief-of-staff', DELIVERY_ROLE_ID: 'chief-of-staff' }).error, /neither yours nor one you serve/);
});

test('plugin-local: a project folder (the project root, where the quickstart installs the plugin) is allowed on the same terms as the project\'s role folders', () => {
  // own project's root, and a served product's root
  assert.deepEqual(plan(['update', '--dir', home.root], home.root, env).argv, ['plugin', 'update', 'delivery@ai-augmentation-systems', '--scope', 'local']);
  assert.ok(!plan(['update', '--dir', served.root], home.root, env).error);
  // a project this one neither is nor serves
  assert.match(plan(['update', '--dir', other.root], home.root, env).error, /neither yours nor one you serve/);
  // outside a role session: a project folder is allowed; a bare folder is not
  assert.ok(!plan(['update', '--dir', other.root], base, {}, { outside: true }).error);
  const bare = path.join(base, 'bare');
  fs.mkdirSync(bare, { recursive: true });
  assert.match(plan(['update', '--dir', bare], base, {}, { outside: true }).error, /not a role folder .* or a project folder/);
  assert.match(plan(['update', '--dir', bare], home.root, env).error, /not a role folder .* or a project folder/);
});

test('plugin-local: uninstall is refused on the command line; upgrade-teams.js runs it for a retired role\'s folder, always --scope local and on the same folder terms', () => {
  assert.match(plan(['uninstall', '--dir', home.roleDir], '/', env).error, /uninstall is not run by hand; upgrade-teams\.js/);
  assert.deepEqual(plan(['uninstall', '--dir', home.roleDir], '/', env, { retired: true }), { argv: ARGV('uninstall'), cwd: home.roleDir });
  assert.match(plan(['uninstall', '--dir', other.roleDir], '/', env, { retired: true }).error, /neither yours nor one you serve/);
  assert.match(plan(['uninstall', '--scope', 'user'], home.roleDir, env, { retired: true }).error, /scope "user" is not allowed/);
});

// scripts/session-address.test.js — a restarted role session is still reachable: the address is read from the
// role directory the session runs in, never from the name it had before the restart (0.65.22).
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const SA = require('./session-address.js');
const team = JSON.parse(require('fs').readFileSync(path.join(__dirname, 'testing', 'manifest', 'team.json'), 'utf8'));
const root = '/p/example';
const dir = (i) => `/p/example-team/${i}`;
const roster = { 'chief-of-staff': { role_dir: dir('chief-of-staff') }, 'builder-1': { role_dir: dir('builder-1') } };
const sock = (pid) => `/run/user/1/cc-socks/${pid}.sock`;
const run = (want, live) => SA.main([want, '--json'], { who: { root, team }, live, roster });
const out = (want, live) => SA.main([want], { who: { root, team }, live, roster });

test('after a restart the session is listed under a name Claude Code made up: the address is that name, found by its directory', () => {
  const live = [{ pid: 7, sessionId: 's1', cwd: dir('chief-of-staff'), name: 'chief-of-staff-7f', status: 'idle' }];
  const r = out('chief-of-staff', live);
  assert.equal(r.code, 0);
  assert.match(r.out, /^chief-of-staff: send to "chief-of-staff-7f" \(idle\)/);
  // the name the session had before the restart is asked for as a role: the same session answers
  assert.equal(out('chief-of-staff@ex', live).code, 0);
  assert.equal(JSON.parse(run('chief-of-staff', live).out).sessions[0].to, 'chief-of-staff-7f');
});

test('a session whose name holds an @ is addressed by its socket, which SendMessage takes', () => {
  const live = [{ pid: 9, cwd: dir('builder-1'), name: 'builder-1@ex', status: 'busy' }];
  const r = SA.resolve(root, team, 'builder-1', { live, roster, socketOf: sock });
  assert.equal(r.sessions[0].to, 'uds:/run/user/1/cc-socks/9.sock');
});

test('no session in the role directory, another team\'s same-named session, an unreadable list and an unknown role are said, never guessed', () => {
  const other = [{ pid: 3, cwd: '/q/other-team/chief-of-staff', name: 'chief-of-staff@other', status: 'idle' }];
  const none = out('chief-of-staff', other);
  assert.equal(none.code, 1);
  assert.match(none.out, /^No session of chief-of-staff runs now/);
  assert.equal(out('chief-of-staff', null).code, 1);
  assert.match(out('chief-of-staff', null).out, /^Unreadable: /);
  assert.match(out('no-such-role', []).out, /^No role "no-such-role" on this team/);
  assert.equal(SA.main([], { who: { root, team } }).code, 2);
});

test('two sessions in one role directory give no address, unless the roster names one; the socket is printed beside the name (L4)', () => {
  const live = [{ pid: 7, sessionId: 'a', cwd: dir('chief-of-staff'), name: 'chief-of-staff-7f', status: 'idle' }, { pid: 8, sessionId: 'b', cwd: dir('chief-of-staff'), name: 'chief-of-staff-9a', status: 'idle' }];
  const two = SA.main(['chief-of-staff'], { who: { root, team }, live, roster });
  assert.equal(two.code, 1);
  assert.match(two.out, /runs 2 sessions in its directory .* none is the roster's own/);
  const named = SA.main(['chief-of-staff'], { who: { root, team }, live, roster: { 'chief-of-staff': { role_dir: dir('chief-of-staff'), session_id: 'b' } } });
  assert.equal(named.code, 0);
  assert.match(named.out, /the roster's own: send to "chief-of-staff-9a" \(idle\)/);
  const r = SA.resolve(root, team, 'chief-of-staff', { live: [live[0]], roster, socketOf: sock });
  assert.equal(r.chosen.uds, 'uds:/run/user/1/cc-socks/7.sock');
  assert.match(SA.lines(r, 'x')[0], /send to "chief-of-staff-7f" \(idle\), or to uds:\/run\/user\/1\/cc-socks\/7\.sock\./);
});

test('--project inside a role session names a product only when its committed team.json says the session\'s project serves it; the answer is that product\'s role (M1)', () => {
  const { harness } = require('./testing/role-harness.js');
  const { spawnSync } = require('child_process');
  const h = harness({});
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1' };
  const prod = (servedBy) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-prod-'));
    fs.mkdirSync(path.join(d, '.delivery', 'team'), { recursive: true });
    const t = JSON.parse(fs.readFileSync(path.join(h.root, '.delivery', 'team', 'team.json'), 'utf8'));
    t.project = 'orchard'; t.prefix = 'or';
    fs.writeFileSync(path.join(d, '.delivery', 'team', 'team.json'), JSON.stringify({ ...t, roles: t.roles.map((r) => (servedBy && r.id === 'chief-of-staff' ? { ...r, served_by: h.root } : r)) }));
    fs.copyFileSync(path.join(h.root, '.delivery', 'team', 'hosts.json'), path.join(d, '.delivery', 'team', 'hosts.json'));
    for (const a of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'p']]) spawnSync('git', ['-C', d, ...a], { env: gitEnv });
    return d;
  };
  const ask = (project) => SA.main(['builder-1', '--project', project], { cwd: h.roleDir('delivery-lead'), env: { ...process.env, DELIVERY_ROLE: 'delivery-lead' }, live: [], roster: {} });
  const served = prod(true);
  // a served product: its own team's builder-1 is asked for (none runs, so exit 1 naming that team's builder), never the caller's
  const r = ask(served);
  assert.equal(r.code, 1);
  assert.match(r.out, /^No session of builder-1 runs now/);
  assert.equal(SA.main(['builder-1', '--project', served, '--json'], { cwd: h.roleDir('delivery-lead'), env: { ...process.env, DELIVERY_ROLE: 'delivery-lead' }, live: [{ pid: 5, cwd: path.join(path.dirname(served), 'orchard-team', 'builder-1'), name: 'builder-1-zz', status: 'idle' }], roster: {} }).code, 0);
  // a product that is not served, and the caller's own project written out, are judged
  assert.match(ask(prod(false)).out, /neither this session's project nor a product it serves/);
  assert.equal(ask(h.root).code, 1);
  assert.doesNotMatch(ask(h.root).out, /neither/);
});

test('--project is refused when the working directory is another role directory than the session\'s own (second review, HIGH)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-hi-'));
  const mk = (n, instance) => { const d = path.join(root, n); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, '.delivery-role.json'), JSON.stringify({ instance, role: instance, project_root: root })); return d; };
  const mine = mk('mine', 'chief-of-staff');
  const theirs = mk('theirs', 'chief-of-staff');
  const hm = mk('hm', 'host-manager');
  const env = { DELIVERY_ROLE: 'chief-of-staff', DELIVERY_ROLE_DIR: mine, DELIVERY_PROJECT_ROOT: root };
  for (const cwd of [theirs, hm]) {
    const r = SA.main(['builder', '--project', root], { cwd, env, live: [], roster: {} });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /--project is refused: .*not this session's own|--project is refused: the role marker names/);
  }
});

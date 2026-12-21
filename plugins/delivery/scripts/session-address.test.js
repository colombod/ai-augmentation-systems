// scripts/session-address.test.js — a restarted role session is still reachable: the address is read from the
// role directory the session runs in, never from the name it had before the restart (0.65.22).
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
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
  assert.match(r.out, /^chief-of-staff: send to "chief-of-staff-7f" \(idle\)\./);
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

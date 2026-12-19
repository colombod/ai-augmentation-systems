// scripts/lib/front-door.test.js — team-runtime-28: the front door's spec, its unit, its undo, the hand-written
// listeners it names and leaves, and the watchdog keeping an installed one up. The install itself and the
// owner's typed yes are in migrate-apply.test.js; the role-server count in host-capacity.test.js.
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const FD = require('./front-door.js');
const HM = require('./host-manager.js');
const HMS = require('../host-manager.js');
const { fakeDirectory } = require('../testing/fake-service-directory.js');

const scratch = () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'front-door-'));
  return { home, env: { HOME: home, DELIVERY_HOST: 'pc', PATH: '/usr/bin' } };
};

test('front door spec: its own unit and a directory outside every role directory, capacity 4, worktree mode', () => {
  const { home, env } = scratch();
  const p = FD.plan({ env, home });
  assert.equal(p.s.unit, 'delivery-front-door.service');
  assert.equal(p.s.file, path.join(home, '.config', 'systemd', 'user', 'delivery-front-door.service'));
  assert.equal(p.s.dir, path.join(home, '.local', 'state', 'delivery', 'front-door'));
  assert.deepEqual(p.s.args, ['remote-control', '--name', 'pc', '--spawn', 'worktree', '--capacity', '4']);
  assert.equal(FD.plan({ env: { ...env, XDG_STATE_HOME: path.join(home, 's') }, home }).s.dir, path.join(home, 's', 'delivery', 'front-door'));
  for (const l of ['WorkingDirectory=' + p.s.dir, 'ExecStart=/usr/bin/env "claude" "remote-control" "--name" "pc" "--spawn" "worktree" "--capacity" "4"', 'Restart=always', 'StartLimitBurst=5', 'RestartMaxDelaySec=30min', 'TasksMax=4096', 'WantedBy=default.target']) assert.ok(p.body.split('\n').includes(l), l);
  assert.deepEqual(p.undo, ['systemctl --user disable --now delivery-front-door.service', `rm -f ${p.s.file}`, 'systemctl --user daemon-reload', `rm -rf ${p.s.dir}`]);
});

test('front door state: absent, installed, out of date; listeners the plugin did not write are named', () => {
  const { home, env } = scratch();
  const p = FD.plan({ env, home });
  assert.deepEqual(FD.state(p.s, p.body, { home }), { state: 'absent', hand: [] });
  const units = HM.unitDir(home);
  fs.mkdirSync(units, { recursive: true });
  fs.writeFileSync(path.join(units, 'claude-rc.service'), '[Service]\nExecStart=/opt/tools/bin/claude remote-control --name pc\n');
  fs.writeFileSync(path.join(units, 'delivery-role-x.service'), '[Service]\nExecStart=/usr/bin/env node launcher host-manager.js run-session\n');
  fs.writeFileSync(path.join(units, 'other.service'), '[Service]\nExecStart=/usr/bin/sleep 1\n');
  assert.deepEqual(FD.handWritten({ home }), ['claude-rc.service']);
  assert.equal(FD.label(FD.state(p.s, p.body, { home })), 'a hand-written listener (claude-rc.service), left alone');
  fs.writeFileSync(p.s.file, p.body);
  assert.equal(FD.state(p.s, p.body, { home }).state, 'installed');
  fs.writeFileSync(p.s.file, 'x');
  assert.equal(FD.state(p.s, p.body, { home }).state, 'out of date');
});

test('front door directory is a git repository with one commit, made once', () => {
  const { home } = scratch();
  const dir = path.join(home, 'fd');
  assert.deepEqual(FD.ensureDir(dir), { made: true });
  const log = require('child_process').execFileSync('git', ['-C', dir, 'log', '--oneline'], { encoding: 'utf8' }).trim().split('\n');
  assert.equal(log.length, 1);
  assert.deepEqual(FD.ensureDir(dir), { made: false }, 'a repository already there is left as it is');
});

test('install-front-door dry run prints the unit and the undo and writes nothing, also from a role session', () => {
  const { home, env } = scratch();
  const units = HM.unitDir(home);
  fs.mkdirSync(units, { recursive: true });
  fs.writeFileSync(path.join(units, 'claude-rc.service'), '[Service]\nExecStart=/opt/tools/bin/claude remote-control --name pc\n');
  const before = fs.readdirSync(home, { recursive: true }).sort();
  const calls = [];
  for (const e of [env, { ...env, DELIVERY_ROLE: 'reality-checker' }]) {
    const r = HMS.main(['install-front-door', '--dry-run', '--project', home], { env: e, home, exec: (c, a) => { calls.push(a.join(' ')); return ''; }, has: () => true, cwd: home });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^Dry run\. The front door of pc runs as delivery-front-door\.service: claude remote-control --name pc --spawn worktree --capacity 4/);
    assert.match(r.out, /Left alone: claude-rc\.service/);
    assert.match(r.out, /Would write .*delivery-front-door\.service:\n\[Unit\]/);
    assert.match(r.out, /Undo, in order:\n {2}systemctl --user disable --now delivery-front-door\.service/);
    assert.match(r.out, /Nothing was written\.$/);
  }
  assert.deepEqual(fs.readdirSync(home, { recursive: true }).sort(), before, 'nothing written');
  assert.deepEqual(calls, [], 'no systemctl run');
  // the install itself is refused in a role session
  const no = HMS.main(['install-front-door', '--project', home], { env: { ...env, DELIVERY_ROLE: 'builder' }, home, has: () => true, cwd: home });
  assert.equal(no.code, 1);
  assert.match(no.out, /outside any role session/);
});

test('the watchdog keeps an installed front door up and never installs one', () => {
  const { home, env } = scratch();
  const root = path.join(home, 'alpha');
  fs.mkdirSync(path.join(root, '.delivery', 'watchdog'), { recursive: true });
  const W = require('../watchdog.js');
  const dir = fakeDirectory({ registered: ['delivery-front-door.service'] });
  let active = 'failed';
  const calls = [];
  const exec = (c, a) => { calls.push(a.join(' ')); if (a.includes('is-active')) { if (active === 'active') return 'active\n'; const e = new Error('inactive'); e.stdout = `${active}\n`; throw e; } return ''; };
  assert.equal(W.ensureFrontDoor(root, { home, exec, sdFetch: dir.fetch }), null, 'not installed: nothing');
  assert.deepEqual(calls, []);
  const p = FD.plan({ env, home });
  fs.mkdirSync(path.dirname(p.s.file), { recursive: true });
  fs.writeFileSync(p.s.file, p.body);
  assert.equal(W.ensureFrontDoor(root, { home, exec, sdFetch: dir.fetch, now: '2026-12-19T10:00:00Z' }), 'front door: delivery-front-door.service was failed; reset its failed state and started it');
  assert.deepEqual(calls, ['--user is-active delivery-front-door.service', '--user reset-failed delivery-front-door.service', '--user start delivery-front-door.service']);
  active = 'active';
  calls.length = 0;
  assert.equal(W.ensureFrontDoor(root, { home, exec, sdFetch: dir.fetch }), null, 'up: left as it is');
  assert.deepEqual(calls, ['--user is-active delivery-front-door.service']);
});

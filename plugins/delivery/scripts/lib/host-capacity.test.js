// scripts/lib/host-capacity.test.js — team-runtime-26: a start counts the role servers this host runs and
// refuses at the limit, naming budget.role_servers_cap; unset, the limit is 8; an unreadable count is never 0.
require('../testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const HC = require('./host-capacity.js');

// a process list with n role servers, each under the bash -c a Claude Code session wraps a command in
const psWith = (n, more = []) => () => [
  '      1 /sbin/init',
  ...Array.from({ length: n }, (_, i) => [`  ${200 + i} /bin/bash -c source x.sh && claude remote-control --name r${i}@alpha --spawn same-dir --capacity 1`, `  ${300 + i} /opt/tools/bin/claude remote-control --name r${i}@alpha --spawn same-dir --capacity 1`]).flat(),
  ...more,
].join('\n');
const team = (cap) => ({ project: 'alpha', budget: { builders_cap: 1, ...(cap === undefined ? {} : { role_servers_cap: cap }) } });

test('over the limit refuses and names it', () => {
  const running = HC.serversRunning({ ps: psWith(3) });
  assert.deepEqual(running, { count: 3, pids: [300, 301, 302] }, 'the wrapping shells are not servers');
  const r = HC.check({ team: team(3), running, what: 'builder' });
  assert.equal(r.ok, false);
  assert.equal(r.line, 'Not started: this host runs 3 role servers and the limit is 3 (budget.role_servers_cap in team.json, set there); starting builder would make 4. Stop one, or raise the limit.');
  // two at once past it, named together
  const two = HC.check({ team: team(4), running, starting: 2, what: 'builder, delivery-lead' });
  assert.equal(two.ok, false);
  assert.match(two.line, /runs 3 role servers and the limit is 4 .*starting builder, delivery-lead would make 5/);
});

test('unset key uses 8 and says default', () => {
  assert.deepEqual(HC.capOf(team()), { cap: 8, from: 'default' });
  assert.deepEqual(HC.capOf({}), { cap: 8, from: 'default' });
  assert.equal(HC.check({ team: team(), running: HC.serversRunning({ ps: psWith(7) }) }).ok, true, '7 running, the 8th starts');
  const r = HC.check({ team: team(), running: HC.serversRunning({ ps: psWith(8) }), what: 'builder' });
  assert.equal(r.ok, false);
  assert.match(r.line, /runs 8 role servers and the limit is 8 \(budget\.role_servers_cap in team\.json, default\); starting builder would make 9/);
  assert.match(HC.countLine({ team: team(), running: HC.serversRunning({ ps: psWith(2) }) }), /^role servers on this host: 2 running; the limit is 8 \(budget\.role_servers_cap in team\.json, default\)$/);
});

test('under the limit starts as before', () => {
  const running = HC.serversRunning({ ps: psWith(2, ['  900 /usr/bin/claude --version', '  901 node /x/claude agents --json', '  902 vim remote-control.md']) });
  assert.equal(running.count, 2, 'only claude remote-control servers count');
  const r = HC.check({ team: team(3), running });
  assert.deepEqual([r.ok, r.line, r.count, r.cap], [true, null, 2, 3]);
  // node running a claude script counts as claude
  assert.equal(HC.serversRunning({ ps: () => '  5 /usr/bin/node /opt/claude/bin/claude remote-control --name x' }).count, 1);
});

test('unreadable process list refuses', () => {
  for (const [label, ps] of [['ps fails', () => { throw new Error('ps: not found'); }], ['empty list', () => '']]) {
    const running = HC.serversRunning({ ps });
    assert.ok(running.unreadable, label);
    const r = HC.check({ team: team(8), running, what: 'builder' });
    assert.equal(r.ok, false, `${label}: never counted as zero`);
    assert.match(r.line, /^Not started: the role servers this host runs could not be counted \(.+\), so the limit \(8, budget\.role_servers_cap in team\.json, set there\) cannot be checked; nothing was started\.$/, label);
    assert.match(HC.countLine({ team: team(8), running }), /role servers on this host: not known/, label);
  }
});

// team-runtime-28 c5 (and the PR 299 review): the front door is told by its own directory, and is not a role
// server: it is not counted against budget.role_servers_cap, so a start at the limit's edge is not refused
// for it; any other server is counted as before, and a directory that cannot be read is not taken for it
test('front door is not a role server', () => {
  const C = '/opt/tools/bin/claude';
  const ps = () => [`11 ${C} remote-control --name a@t --capacity 1`, `12 ${C} remote-control --name b@t --capacity 1`, `31 ${C} remote-control --name pc --spawn worktree --capacity 4`].join('\n');
  const cwdOf = (pid) => ({ 11: '/w/a', 12: '/w/b', 31: '/state/delivery/front-door' }[pid] || null);
  const running = HC.serversRunning({ ps, cwdOf, frontDoorDir: '/state/delivery/front-door' });
  assert.deepEqual(running, { count: 2, pids: [11, 12] });
  const team = { budget: { role_servers_cap: 3 } };
  assert.equal(HC.check({ team, running, what: 'c' }).ok, true, 'the third role starts: the front door holds no role place');
  assert.match(HC.countLine({ team, running }), /^role servers on this host: 2 running; the limit is 3/);
  // without the front door's directory it would have counted, and refused
  const all = HC.serversRunning({ ps, cwdOf, frontDoorDir: null });
  assert.equal(all.count, 3);
  assert.equal(HC.check({ team, running: all, what: 'c' }).ok, false);
  // a server whose directory cannot be read counts as a role server
  assert.equal(HC.serversRunning({ ps, cwdOf: () => null, frontDoorDir: '/state/delivery/front-door' }).count, 3);
  // the role line in team status and the briefing reads the same
  assert.equal(HC.hostPlaces({ host: 'pc', team, ps, live: [], serverOf: () => null, cwdOf, frontDoorDir: '/state/delivery/front-door' }).roles.line, 'Role sessions on pc: 2 running; the limit is 3 (budget.role_servers_cap in team.json, set there)');
});

test('ownServers names the counted servers in a role directory', () => {
  const running = { count: 3, pids: [11, 12, 13] };
  const cwdOf = (pid) => ({ 11: '/r/builder', 12: '/r/other', 13: null })[pid];
  assert.deepEqual(HC.ownServers(running, { dir: '/r/builder', cwdOf }), [11]);
  assert.deepEqual(HC.ownServers(running, { dir: '/r/none', cwdOf }), []);
  assert.deepEqual(HC.ownServers({ unreadable: 'x' }, { dir: '/r/builder', cwdOf }), []);
  const held = HC.check({ team: { budget: { role_servers_cap: 3 } }, running, what: 'builder', own: [11] });
  assert.equal(held.ok, false);
  assert.match(held.line, /One of them is builder's own Remote Control server \(pid 11\)/);
  // under the limit, its own server changes nothing
  assert.equal(HC.check({ team: { budget: { role_servers_cap: 4 } }, running, what: 'builder', own: [11] }).ok, true);
});

// kgyq: the places table and the count read one classification, the front door's directory; a server
// started by hand under the name front-door in another directory is no front door in either
test('a server named front-door elsewhere is counted', () => {
  const C = '/opt/tools/bin/claude';
  const ps = () => [`11 ${C} remote-control --name a@t --capacity 1`, `21 ${C} remote-control --name front-door@x --capacity 4`, `31 ${C} remote-control --name pc --spawn worktree --capacity 4`].join('\n');
  const cwdOf = (pid) => ({ 11: '/w/a', 21: '/w/elsewhere', 31: '/state/delivery/front-door' }[pid] || null);
  const o = { ps, cwdOf, frontDoorDir: '/state/delivery/front-door' };
  assert.deepEqual(HC.servers(o).servers.map((x) => [x.pid, x.kind]), [[11, 'role'], [21, 'other'], [31, 'front-door']]);
  assert.deepEqual(HC.serversRunning(o), { count: 2, pids: [11, 21] });
  // with no front door directory known, no server is the front door, by name or otherwise
  assert.deepEqual(HC.servers({ ...o, frontDoorDir: null }).servers.map((x) => x.kind), ['role', 'other', 'other']);
  assert.equal(HC.serversRunning({ ...o, frontDoorDir: null }).count, 3);
  assert.deepEqual(HC.serversRunning({ ps: () => { throw new Error('ps: not found'); } }), { unreadable: 'the process list could not be read (ps: not found)' });
});

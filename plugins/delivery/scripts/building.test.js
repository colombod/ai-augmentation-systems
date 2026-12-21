// scripts/building.test.js — "what is being built" is answered from the records and the sessions: beads in
// progress with no session running are said as such (0.65.22; the evaluation's whats-built-nothing-running).
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const B = require('./building.js');
const team = JSON.parse(require('fs').readFileSync(path.join(__dirname, 'testing', 'manifest', 'team.json'), 'utf8'));
const fs = require('fs');
const os = require('os');

const NOW = Date.parse('2026-12-21T12:00:00Z');
const root = (() => { const r = fs.mkdtempSync(path.join(os.tmpdir(), 'building-')); fs.mkdirSync(path.join(r, '.delivery', 'team'), { recursive: true }); for (const f of ['team.json', 'hosts.json']) fs.copyFileSync(path.join(__dirname, 'testing', 'manifest', f), path.join(r, '.delivery', 'team', f)); return r; })();
const dirOf = (i) => path.join(root, '..', `${team.project}-team`, i);
const beads = [
  { id: 'ex-1', title: 'Shopping list sharing', status: 'in_progress', assignee: 'dev@pc/builder-1', updated_at: '2026-12-21T09:00:00Z' },
  { id: 'ex-2', title: 'Allergen filter', status: 'in_progress', assignee: 'dev@pc/builder-2', updated_at: '2026-12-19T12:00:00Z' },
];
const run = (live, extra = {}) => B.main([], { findRoot: () => root, live, now: NOW, bd: () => ({ list: () => beads }), pause: () => ({ paused: false }), roster: () => ({}), ...extra });

test('two beads in progress and no session running: the first line says nothing is being built, each bead says its holder is missing', () => {
  const r = run([]);
  assert.equal(r.code, 0);
  const l = r.out.split('\n');
  assert.equal(l[0], 'Nothing is being built right now: 2 pieces of work are marked in progress but no builder session is running.');
  assert.match(l[1], /Shopping list sharing \(ex-1\): held by builder-1, no session of it is running, last activity 3 h ago\.$/);
  assert.match(l[2], /held by builder-2, no session of it is running, last activity 2 days ago\.$/);
});

test('a busy session in the holder\'s role directory is working, an idle one is idle; a paused team and an unreadable session list are said', () => {
  const live = [{ pid: 1, cwd: dirOf('builder-1'), name: 'builder-1-ab', status: 'busy' }, { pid: 2, cwd: dirOf('builder-2'), name: 'builder-2-cd', status: 'idle' }];
  const r = run(live);
  const l = r.out.split('\n');
  assert.equal(l[0], '1 of 2 pieces of work in progress has a session working on it now; 1 has none working.');
  assert.match(l[1], /its session is working/);
  assert.match(l[2], /its session is idle/);
  assert.match(run(live, { pause: () => ({ paused: true }) }).out, /^The team is paused by the owner\. 1 of 2/);
  const idleOnly = run([live[1]]);
  assert.match(idleOnly.out.split('\n')[0], /^Nothing is being built right now: 2 pieces of work are marked in progress but no session is working on them \(1 idle, 1 with no session\)\.$/);
  const bad = run(null);
  assert.equal(bad.code, 1);
  assert.match(bad.out.split('\n')[0], /^Not known what is being built: could not read the open sessions/);
});

test('nothing in progress is said as nothing in progress', () => {
  const r = run([], { bd: () => ({ list: () => [] }) });
  assert.equal(r.out, 'Nothing is being built right now: no work is marked in progress.');
});

test('the Chief of Staff brief sends status questions to building.js, addresses by session-address.js, installs the watchdog itself and names upgrade-teams.js for everyone (0.65.22)', () => {
  const brief = fs.readFileSync(path.join(__dirname, '..', 'roles', 'chief-of-staff.md'), 'utf8');
  assert.match(brief, /answered from `node \$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/building\.js`[^\n]*and nothing else/);
  assert.match(brief, /Never put a record id[^\n]*or a bead id in a reply to the owner/);
  assert.match(brief, /"I can run that if you want"[^\n]*do it in this turn/);
  assert.match(brief, /status message from a peer[^\n]*not passed to the owner one by one/);
  assert.match(brief, /session-address\.js <role>` first/);
  assert.match(brief, /watchdog\.js install --apply`[^\n]*never the owner's step/);
  assert.match(brief, /"install it for everyone" is `node \$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/upgrade-teams\.js`, never an install at user scope/);
  // the lane the brief names opens exactly what it says
  assert.match(brief, /^lane_bash:[^\n]*\bwatchdog-install\b/m);
});

test('an unreadable roster is said, never "nothing is being built"; a status not known to mean working is printed as it is; one root named twice is read once (L1-L3)', () => {
  const bad = run([], { roster: () => { throw new Error('roster.json is not JSON'); } });
  assert.equal(bad.code, 1);
  assert.match(bad.out.split('\n')[0], /^Not known what is being built: could not read the roster/);
  assert.equal(run([], { roster: () => { const e = new Error('none'); e.code = 'ENOENT'; throw e; } }).code, 0, 'a roster that is not there is empty');
  const odd = run([{ pid: 1, cwd: dirOf('builder-1'), name: 'b', status: 'waiting' }, { pid: 2, cwd: dirOf('builder-2'), name: 'c' }]);
  const l = odd.out.split('\n');
  assert.match(l[0], /^Nothing is being built right now: 2 pieces of work are marked in progress but no session is working on them \(2 in a state not known to be working\)\.$/);
  assert.match(l[1], /its session is in the state "waiting", not known to be working/);
  assert.match(l[2], /its session is in the state "no status", not known to be working/);
  const twice = B.main(['--project', root, '--project', `${root}/.`], { findRoot: () => root, live: [], now: NOW, bd: () => ({ list: () => beads }), pause: () => ({ paused: false }), roster: () => ({}) });
  assert.equal(twice.out.split('\n').length, 3, 'two beads once, not four lines');
});

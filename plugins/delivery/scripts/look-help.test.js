// scripts/look-help.test.js — the one answer look.js --answer and the help skill give, from made-up readings.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const L = require('./lib/look.js');

const ROOT = path.join(__dirname, '..');
const ok = (v) => ({ ok: true, v });
const CTX = { now: Date.parse('2026-01-10T00:00:00Z'), scripts: '/s', tilde: (p) => p };
const role = (instance, running, more = {}) => ({ instance, role: instance, running, ...more });
const upgrade = { stamp: null, failed: false, looked: null };
const job = (more = {}) => ok({ installed: true, damaged: false, last: CTX.now - 60e3, every: 900, timer: 'running', timerWhy: null, upgrade, warnings: [], refused: [], ...more });
const roles = (...list) => ok({ roles: list, chief: { project: 'garden', running: list.some((r) => r.instance === 'chief-of-staff' && r.running) }, waiting: [], elsewhere: 0, none: null, paused: false, room: null });
const work = (more = {}) => ok({ tracker: { ok: true }, open: 1, inProgress: 0, unheld: 0, away: 0, claims: [], stops: [], unread: [], ledger: null, ...more });
const UP = roles(role('chief-of-staff', true), role('delivery-lead', true), role('builder', true));
const FINE = { manifest: ok({ name: 'garden', problems: [] }), pause: ok({ paused: false }), roles: UP, job: job(), work: work() };
const NONE = { problems: [], unread: [], fine: ['the list of teams holds 1'] };
const answerFor = (parts, machine = NONE) => {
  const a = L.answer({ teams: [L.lookTeam({ root: '/x/garden', parts: { ...FINE, ...parts } }, CTX)], machine });
  return { ...a, text: L.renderAnswer(a) };
};

test('help: each cause gets its answer, the worst first', () => {
  // the automatic job missing, alone: said, and never as something to install
  for (const missing of [job({ installed: false, last: null }), job({ timer: 'stopped' }), job({ last: CTX.now - 86400e3 }), job({ last: null })]) {
    const a = answerFor({ job: missing });
    assert.equal(a.kind, 'session');
    assert.match(a.text, /^A session of the team does this\.\ngarden: (Nothing wakes, starts or upgrades this team by itself|The automatic job does not run)\./);
    assert.match(a.text, /Next: The team does not wake by itself; leave it to a session of the team\. Who: the Chief of Staff of garden, who is running\./);
    assert.doesNotMatch(a.text, /install --apply|Install/);
  }
  // a role down with work waiting
  const down = roles(role('chief-of-staff', true), role('delivery-lead', false), role('builder', true));
  down.v.waiting = ['ex-1'];
  const one = answerFor({ roles: down, work: work({ inProgress: 1 }) });
  assert.equal(one.kind, 'session');
  assert.equal(one.problem.level, 1);
  assert.match(one.text, /1 of 3 roles does not run: Delivery Manager\./);
  assert.match(one.text, /team-revive\.js start --only delivery-lead/);
  // a stopped area
  const stop = { label: 'area:auth', title: 'a', a3: null, missing: 'a closed A3' };
  const stopped = answerFor({ work: work({ stops: [stop] }) });
  assert.equal(stopped.kind, 'session');
  assert.match(stopped.text, /No new work may start in 1 area: area:auth\./);
  // two faults at once: the tracker is worse than the job, and the other is counted
  const two = answerFor({ job: job({ installed: false, last: null }), work: work({ tracker: { ok: false, missing: true }, stops: [] }) });
  assert.equal(two.kind, 'do');
  assert.match(two.text, /the work tracker does not answer/);
  assert.equal(two.others, 1);
  assert.match(two.text, /^1 other problem was found\.$/m);
  // a step nobody may take today is not handed to a session
  assert.equal(answerFor({ work: work({ tracker: { ok: false, none: true } }) }).kind, 'do');
  // what needs nothing from anybody is normal
  assert.equal(answerFor({ manifest: ok({ name: 'garden', problems: [], rosterDamaged: 'half a file' }) }).kind, 'normal');
  // the machine's own problem counts beside the teams'
  const list = answerFor({}, { problems: [{ level: 2, what: "The machine's list of teams is gone.", cause: 'x', next: 'Install the job again', who: 'a person at a terminal' }], unread: [], fine: [] });
  assert.equal(list.kind, 'do');
  // and leads over a lesser thing of a team
  const lesser = answerFor({ work: work({ inProgress: 1, claims: [{ id: 'ex-1', holder: 'dev', onTeam: false }] }) }, { problems: [{ level: 2, what: "The machine's list of teams is gone.", cause: 'x', next: 'Put it back', who: 'a person at a terminal' }], unread: [], fine: [] });
  assert.match(lesser.problem.what, /list of teams/);
  assert.equal(lesser.others, 1);
  // a team served by another project's Chief of Staff, who runs
  const served = roles(role('delivery-lead', true), role('builder', true));
  served.v.chief = { project: 'home', running: true };
  assert.match(answerFor({ roles: served, job: job({ installed: false, last: null }) }).text, /Who: the Chief of Staff of home, who is running\./);
});

test('help: a pause the owner gave is normal; one that cannot be verified is not', () => {
  const rest = roles(role('chief-of-staff', false), role('delivery-lead', false));
  const paused = answerFor({ pause: ok({ paused: true, since: '2026-01-02T00:00:00Z' }), roles: rest, work: work({ inProgress: 1 }), job: job({ installed: false, last: null }) });
  assert.equal(paused.kind, 'normal');
  assert.match(paused.text, /^This is normal\.\ngarden is paused by the owner since 2026-01-02/);
  assert.doesNotMatch(paused.text, /team-revive|Install/);
  // something that stops the team altogether leads, and the pause is still said
  const broken = answerFor({ pause: ok({ paused: true, since: '2026-01-02T00:00:00Z' }), work: work({ tracker: { ok: false, missing: true } }) });
  assert.equal(broken.kind, 'do');
  assert.match(broken.text, /The pause itself is normal\./);
  assert.match(broken.text, /the work tracker does not answer/);
  const unverified = answerFor({ pause: ok({ paused: null, why: 'the record does not verify', damaged: false }) });
  assert.notEqual(unverified.kind, 'normal');
  assert.match(unverified.text, /the pause cannot be read/);
  assert.doesNotMatch(unverified.text, /This is normal/);
});

test('help: an unread part is named and nothing-wrong is not said for it', () => {
  const a = answerFor({ work: { ok: false, why: 'no answer within 11 s' } });
  assert.equal(a.kind, 'unread');
  assert.match(a.text, /^I could not read part of this.*\nCould not read the work tracker: no answer within 11 s\.$/);
  assert.doesNotMatch(a.text, /nothing wrong|is fine|are fine|all is well/i);
  // with a problem beside it, the problem is answered and the unread part is still named
  const both = answerFor({ job: job({ installed: false, last: null }), ci: { ok: false, why: 'gh is not there' } });
  assert.equal(both.kind, 'session');
  assert.match(both.text, /^Could not read the main build: gh is not there\.$/m);
  const machine = answerFor({}, { problems: [], unread: [{ line: 'Could not read which sessions are open: x.' }], fine: [] });
  assert.equal(machine.kind, 'unread');
  // nothing found, all read: said as what was read, and as no proof
  const fine = answerFor({});
  assert.equal(fine.kind, 'nothing');
  assert.match(fine.text, /^I found nothing wrong in what I could read\.\nRead: .*the tracker answers.*\.\nThat is not a proof that nothing is wrong, and reporting a fault from here is not possible yet\.$/s);
  const nobody = L.answer({ teams: [], machine: NONE });
  assert.match(L.renderAnswer(nobody), /No team is known on this machine\./);
});

test('help: the skill names only commands that exist, keeps to the plugin and changes nothing, and the other places point to it', () => {
  const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
  const skill = read('skills', 'help', 'SKILL.md');
  const named = [...skill.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([\w./-]+\.(?:js|md))/g)].map((m) => m[1]);
  assert.ok(named.length >= 3);
  for (const f of named) assert.ok(fs.existsSync(path.join(ROOT, f)), f);
  for (const flag of [...skill.matchAll(/look\.js (--[\w-]+)/g)].map((m) => m[1])) assert.ok(require('./look.js').parse([flag, ...(flag === '--project' ? ['x'] : [])]), flag);
  assert.match(skill, /fault in the person's own product .* not this plugin's business/);
  assert.match(skill, /It changes nothing and sends nothing/);
  for (const f of [['roles', 'chief-of-staff.md'], ['skills', 'team', 'SKILL.md'], ['docs', 'quickstart.md']]) assert.match(read(...f), /\/delivery:help/, f.join('/'));
});

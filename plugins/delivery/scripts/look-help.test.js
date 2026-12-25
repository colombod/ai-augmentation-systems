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
  // the automatic job missing or not running, alone: a session's step, which is to install it again
  for (const missing of [job({ installed: false, last: null }), job({ timer: 'stopped' }), job({ last: CTX.now - 86400e3 }), job({ last: null })]) {
    const a = answerFor({ job: missing });
    assert.equal(a.kind, 'session');
    assert.match(a.text, /^A session of the team does this\.\ngarden: (Nothing wakes, starts or upgrades this team by itself|The automatic job does not run)\./);
    assert.match(a.text, /^Next: Install it( again)?\. Who: the Chief of Staff of garden, who is running\.\n  node \/s\/watchdog\.js install --apply --project \/x\/garden$/m);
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
  // a step nobody may take today is not called a thing to do
  const none = answerFor({ work: work({ tracker: { ok: false, none: true } }) });
  assert.equal(none.kind, 'nobody');
  assert.match(none.text, /^There is nothing you can do about this yet\.\n/);
  assert.match(none.text, /^Why nobody should take the step now: Put the folder back from a copy; no command does it\.\nMeanwhile: .*the main build|^Meanwhile: .*the automatic job ran/m);
  assert.doesNotMatch(none.text, /Do this one thing|is fine|all is well/i);
  // at the same level a step somebody can take leads, though the other was found first
  const tie = answerFor({ work: work({ ledger: 'half a line', stops: [stop] }) });
  assert.equal(tie.kind, 'session');
  assert.match(tie.problem.what, /No new work may start/);
  // a tracker that did not answer in time: looking again is a step
  const late = answerFor({ work: work({ tracker: { ok: false, timedOut: true, why: 'no answer within 8 s' } }) });
  assert.equal(late.kind, 'do');
  assert.match(late.text, /^Next: Look again in a minute/m);
  // what needs nothing from anybody is normal alone, and comes after anything that needs somebody or was not read
  const roster = { manifest: ok({ name: 'garden', problems: [], rosterDamaged: 'half a file' }) };
  assert.equal(answerFor(roster).kind, 'normal');
  assert.match(answerFor({ ...roster, work: work({ stops: [stop] }) }).text, /^A session of the team does this\.\ngarden: No new work may start/);
  const unread = answerFor({ ...roster, work: { ok: false, why: 'no answer' } });
  assert.equal(unread.kind, 'unread');
  assert.doesNotMatch(unread.text, /This is normal/);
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

test('help: with no role running the answer gives the step that starts one', () => {
  const rest = roles(role('chief-of-staff', false), role('delivery-lead', false));
  const atRest = { roles: rest, work: work({ open: 0 }), prs: ok({ open: [] }) };
  // no work waits: nothing is wrong with the list, and the person still gets the step
  const a = answerFor(atRest);
  assert.equal(a.kind, 'nothing');
  assert.equal(a.others, 0);
  assert.match(a.text, /^I found nothing wrong/);
  assert.match(a.text, /^Nothing is wrong: no work waits, and that step is only for starting work\.$/m);
  assert.doesNotMatch(a.text, /other problem/);
  assert.match(a.text, /Nobody is working: none of the 2 roles runs\./);
  assert.match(a.text, /^  node \/s\/team-revive\.js start --only delivery-lead --project \/x\/garden$/m);
  const team = L.lookTeam({ root: '/x/garden', parts: { ...FINE, ...atRest } }, CTX);
  assert.deepEqual(team.problems, []);
  assert.equal(team.headline, 'garden is fine.');
  assert.ok(team.fine.some((f) => /0 of 2 roles run, and no work waits/.test(f)), team.fine.join(';'));
  // it leads over the missing job, which alone starts nobody while no work waits
  assert.match(answerFor({ ...atRest, job: job({ installed: false, last: null }) }).problem.what, /Nobody is working/);
  // what stops the team altogether still leads
  assert.match(answerFor({ ...atRest, ci: ok({ red: true, workflows: [], branch: 'main' }) }).problem.what, /the build of the main branch is red/);
  // and not under the owner's pause
  assert.equal(answerFor({ ...atRest, pause: ok({ paused: true, since: null }) }).kind, 'normal');
});

test('help: what works meanwhile is that of the problem\'s own team', () => {
  const team = (name, parts) => L.lookTeam({ root: `/x/${name}`, parts: { ...FINE, manifest: ok({ name, problems: [] }), ...parts } }, CTX);
  const gone = { work: work({ tracker: { ok: false, none: true } }) };
  const a = L.answer({ teams: [team('acme', gone), team('garden', { ...gone, ci: ok({ red: false }) })], machine: NONE });
  const [first, second] = [a.problem, ...a.rest];
  assert.doesNotMatch(first.meanwhile, /main build/);
  assert.match(second.meanwhile, /the main build is not red/);
  assert.match(L.renderAnswer(a, { all: true }).split('garden: ')[1], /Meanwhile: .*the main build is not red/);
});

test('help: a pause outranks only its own team', () => {
  const team = (name, parts) => L.lookTeam({ root: `/x/${name}`, parts: { ...FINE, manifest: ok({ name, problems: [] }), ...parts } }, CTX);
  const resting = team('acme', { pause: ok({ paused: true, since: '2026-01-02T00:00:00Z' }), job: job({ installed: false, last: null }) });
  const stopped = team('garden', { work: work({ stops: [{ label: 'area:auth', title: 'a', a3: null, missing: 'x' }] }) });
  const a = L.answer({ teams: [resting, stopped], machine: NONE });
  assert.equal(a.kind, 'session');
  assert.match(L.renderAnswer(a), /acme is paused.*The pause itself is normal\.\ngarden: No new work may start/);
  const b = L.answer({ teams: [resting, team('garden', { work: { ok: false, why: 'x' } })], machine: NONE });
  assert.equal(b.kind, 'unread');
  assert.equal(L.answer({ teams: [resting, team('garden', {})], machine: NONE }).kind, 'normal');
});

test('help: a team at rest comes after every real problem of another team or the machine, in either order', () => {
  const team = (name, parts) => L.lookTeam({ root: `/x/${name}`, parts: { ...FINE, manifest: ok({ name, problems: [] }), ...parts } }, CTX);
  const resting = team('acme', { roles: roles(role('delivery-lead', false)), work: work({ open: 0 }), prs: ok({ open: [] }) });
  const broken = team('garden', { work: work({ stops: [{ label: 'area:auth', title: 'a', a3: null, missing: 'x' }] }) });
  for (const teams of [[resting, broken], [broken, resting]]) {
    const a = L.answer({ teams, machine: NONE });
    assert.equal(a.team, 'garden');
    assert.match(a.problem.what, /No new work may start/);
    assert.equal(a.others, 0);
    assert.doesNotMatch(L.renderAnswer(a), /other problem|Nobody is working/);
    assert.match(L.renderAnswer(a, { all: true }), /acme: Nobody is working[\s\S]*No work waits, and that step is only for starting work\./);
  }
  const lost = { ...NONE, problems: [{ level: 2, what: "The machine's list of teams has lost garden.", cause: 'c', next: 'Put it back', who: 'the owner, in a terminal' }] };
  const fine = team('garden', {});
  for (const teams of [[resting, fine], [fine, resting]]) {
    const a = L.answer({ teams, machine: lost });
    assert.match(a.problem.what, /has lost garden/);
    assert.equal(a.others, 0);
  }
  // what needs nothing from anybody is no real problem
  const waits = { ...NONE, problems: [{ level: 2, what: 'w', cause: 'c', next: 'Nothing', who: 'the automatic job' }] };
  assert.match(L.answer({ teams: [resting, fine], machine: waits }).problem.what, /Nobody is working/);
  // with a part unread, the step is still given and nothing is not said to be wrong
  const unread = team('garden', { work: { ok: false, why: 'x' } });
  for (const teams of [[resting, unread], [unread, resting]]) {
    const a = L.answer({ teams, machine: NONE });
    assert.equal(a.kind, 'unread');
    assert.match(a.problem.what, /Nobody is working/);
    assert.doesNotMatch(L.renderAnswer(a), /Nothing is wrong/);
  }
  // alone among teams with nothing wrong, and beside another team's pause, the step still leads
  const paused = team('garden', { pause: ok({ paused: true, since: null }) });
  for (const teams of [[resting, paused], [paused, resting]]) assert.match(L.answer({ teams, machine: NONE }).problem.what, /Nobody is working/);
});

test('help: an area is named whole or only counted, and one without a name is never called none', () => {
  const long = 'After a connectivity or power loss, every team comes back and takes up its work';
  const stop = (area, label) => ({ area, label, title: 'a', a3: null, missing: 'a closed A3' });
  const of = (...stops) => answerFor({ work: work({ stops }) }).problem.what;
  assert.equal(of(stop('post', 'post'), stop('ex-1', long), stop('none', null), stop('none', null)), 'No new work may start in 2 areas: post and 1 more. 2 failed checks hold work that is in no named area.');
  assert.equal(of(stop('ex-1', long), stop('ex-2', null)), 'No new work may start in 2 areas that no short name is recorded for.');
  assert.equal(of(stop('none', null)), '1 failed check holds work that is in no named area.');
  assert.equal(of(stop('a', 'alpha'), stop('a', 'alpha'), stop('b', 'beta'), stop('c', 'gamma'), stop('d', 'delta')), 'No new work may start in 4 areas: alpha (2), beta, gamma and 1 more.');
});

test('help: a tracker that is only slow is called slow, is a step somebody can take, and does not stop the team', () => {
  const a = answerFor({ work: work({ tracker: { ok: false, timedOut: true, why: 'bd did not answer within 9 s (timed out)' } }) });
  assert.match(a.text, /^Do this one thing\.\ngarden: The work tracker is slow, so what it holds was not read\./);
  assert.doesNotMatch(a.text, /does not answer|nobody may|can be read, claimed/);
  assert.equal(a.problem.level, 2);
});

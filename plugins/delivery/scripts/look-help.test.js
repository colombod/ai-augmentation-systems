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
    assert.equal(a.kind, 'nobody');
    assert.match(a.text, /^There is nothing you can do about this yet\.\ngarden: (Nothing wakes, starts or upgrades this team by itself|The automatic job does not run)\.\nWhy: .*\nWhy nobody should take the step now: Putting the job back now would wake roles that are working/);
    assert.match(a.text, /^Meanwhile: the team does not wake by itself; a session of the team starts roles \(the Chief of Staff of garden, who is running\)\.$/m);
    assert.doesNotMatch(a.text, /Do this one thing|install --apply|Install|^Next:/m);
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
  // at the same level a step somebody can take leads
  const tie = answerFor({ job: job({ installed: false, last: null }), work: work({ stops: [stop] }) });
  assert.equal(tie.kind, 'session');
  assert.match(tie.problem.what, /No new work may start/);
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
  assert.match(answerFor({ roles: served, job: job({ installed: false, last: null }) }).text, /a session of the team starts roles \(the Chief of Staff of home, who is running\)\./);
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
  assert.equal(both.kind, 'nobody');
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

test('help: the automatic job is never offered for install, and the step is one somebody can take', () => {
  const noJob = job({ installed: false, last: null });
  const offers = /install --apply|[Ii]nstall (it|the automatic job)/;
  // no session runs: start the Chief of Staff, or the lead role of a team with none
  const rest = roles(role('chief-of-staff', false), role('delivery-lead', false));
  rest.v.chief = { project: 'garden', root: '/x/garden', instance: 'chief-of-staff', running: false };
  const a = answerFor({ job: noJob, roles: rest, work: work({ open: 0 }), prs: ok({ open: [] }) });
  const jobStep = a.rest.concat(a.problem).find((p) => /Nothing wakes/.test(p.what));
  assert.equal(jobStep.next, 'Start the Chief of Staff of garden, and leave the rest to that session');
  assert.match(jobStep.command, /team-revive\.js start --only chief-of-staff --project \/x\/garden$/);
  const none = roles(role('delivery-lead', false));
  none.v.chief = null;
  const alone = answerFor({ job: noJob, roles: none, work: work({ open: 0 }), prs: ok({ open: [] }) });
  assert.match(alone.rest.concat(alone.problem).find((p) => /Nothing wakes/.test(p.what)).command, /start --only delivery-lead/);
  // no Chief of Staff, but a role runs
  const lead = roles(role('delivery-lead', true));
  lead.v.chief = null;
  assert.match(answerFor({ job: noJob, roles: lead }).text, /^Meanwhile: the team does not wake by itself; a session of the team starts roles\.$/m);
  // a project folder behind its remote with no job: brought up to date by a session, not by installing
  const behind = answerFor({ job: noJob, folder: ok({ git: true, remote: true, main: 'main', branch: 'main', behind: 2, ahead: 0, why: null, fetched: null }) });
  assert.match(L.renderAnswer(behind, { all: true }), /Next: Leave it to a session of the team, which brings it up to date\./);
  assert.doesNotMatch(L.renderAnswer(behind, { all: true }), offers);
  // and who it is left to: the Chief of Staff who runs, else a role of the team that does
  const off = { job: noJob, folder: ok({ git: true, remote: true, main: 'main', branch: 'main', behind: 2, ahead: 0, why: null, fetched: null }) };
  const who = (r) => answerFor({ ...off, roles: r }).rest.concat(answerFor({ ...off, roles: r }).problem).find((p) => /not the same/.test(p.what)).who;
  assert.equal(who(roles(role('chief-of-staff', true), role('delivery-lead', true))), 'the Chief of Staff of garden, who is running');
  assert.equal(who(lead), 'the Delivery Manager, who is running');
  // a start that is held, and the job that would let the owner lift it is not served: waiting, which nobody does
  const held = roles(role('chief-of-staff', true), role('delivery-lead', false, { held: 'it has had the most a day allows' }));
  held.v.waiting = ['ex-1'];
  const wait = answerFor({ roles: held, glass: ok({ served: false, say: {}, used: [] }), work: work({ inProgress: 1 }) });
  assert.equal(wait.kind, 'nobody');
  assert.match(wait.text, /Why nobody should take the step now: A limit on starts holds it until then/);
  assert.doesNotMatch(wait.text, offers);
  // the machine's own list of teams, gone, damaged or shorter: none of its steps installs a job
  for (const t of [{ state: 'missing', backups: 0, lost: ['/x/a'] }, { state: 'unreadable', restore: null, denied: null, why: 'x', lost: ['/x/a'] }, { state: 'ok', lost: ['/x/a'], teams: [] }]) {
    const machine = L.lookMachine({ teams: ok({ file: '/x/list', restore: null, ...t }), sessions: ok([]) }, CTX);
    const m = answerFor({}, machine);
    assert.equal(m.kind, 'do', t.state);
    assert.doesNotMatch(L.renderAnswer(m, { all: true }), offers, t.state);
  }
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

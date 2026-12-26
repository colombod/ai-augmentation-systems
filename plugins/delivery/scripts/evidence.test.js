// The line the owner gets about a running sprint (lib/sprint-line.js), through the commands the Delivery Manager runs.
require('./testing/role-env.js').clearRoleEnv();
require('./testing/own-tmp.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const evidence = require('./evidence.js');
const { goalProject, ownerSets } = require('./testing/goal-fixture.js');
const { makeProject, memBd, ownerVerify } = require('./testing/gate-fixture.js');

const SHA = 'b91055f885f0c292acbfa335c645327217fa5df5';
const FIRST = '2026-12-01T00:00:00Z';
const item = (id, name, over = {}) => ({ id, title: `Title of ${id}`, status: 'in_progress', type: 'task', labels: [], ...over,
  metadata: { declared_at: FIRST, ...(name ? { answers: { name } } : {}), ...(over.metadata || {}) } });
const address = [{ pid: 7, sessionId: 's1', name: 'chief-of-staff-7f', status: 'idle' }];

// a project, its tracker, and evidence.js as the Delivery Manager runs it
function world(beads, { root = makeProject({ checkScript: false }), team } = {}) {
  const t = team || JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'team', 'team.json'), 'utf8'));
  const bd = memBd(beads);
  const who = { root, team: t, roleId: 'delivery-lead', instance: 'delivery-lead', actor: 'dev@pc/delivery-lead', roleDir: null };
  const live = address.map((s) => ({ ...s, cwd: path.join(root, '..', `${t.project}-team`, 'chief-of-staff') }));
  let n = Date.parse(FIRST);
  const run = (...argv) => evidence.main(argv, { bd, who, now: new Date(n += 60000).toISOString(), verifyRecord: ownerVerify('dec-1'), live, roster: {} });
  return { root, bd, run, deploy: (id, sha = SHA) => run('state', id, 'deployed', '--sha', sha) };
}
const said = (r) => (/^For the owner: .*\n {2}(.*)$/m.exec(r.out) || [])[1];
const mark = (r) => /Once it is sent, and only then: .*?evidence\.js (told [^`]*)`/.exec(r.out)[1].split(' ');

test('sprint line: told once, and kept until it was sent', () => {
  const w = world([item('ex-a1', 'You see the total'), item('ex-b2', 'You can export'), item('ex-c3', 'Third'), item('ex-d4', 'Fourth')]);
  const one = w.deploy('ex-a1');
  assert.equal(said(one), "Installed: You see the total. Still to be installed: 3 of the sprint's 4 items.", one.out);
  assert.match(one.out, /send to "chief-of-staff-7f"/);
  // not sent: the next one holds both, and asking again says it again
  const both = w.deploy('ex-b2');
  assert.equal(said(both), "Installed: You see the total; You can export. Still to be installed: 2 of the sprint's 4 items.", both.out);
  assert.equal(said(w.run('sprint-line')), said(both));
  assert.deepEqual(mark(both), ['told', 'ex-a1', 'ex-b2']);
  assert.equal(w.run(...mark(both)).code, 0);
  assert.equal(said(w.deploy('ex-b2')), undefined, 'the same step again');
  assert.equal(said(w.deploy('ex-a1', 'a1b2c3d4e5')), undefined, 'a later build of a change already told');
  assert.equal(w.run('sprint-line').out, 'nothing to tell the owner');
  // the last item closed as not wanted finishes the sprint
  w.deploy('ex-c3');
  w.bd.beads.get('ex-d4').status = 'closed';
  for (const id of ['ex-a1', 'ex-b2', 'ex-c3']) w.bd.beads.get(id).status = 'closed';
  const end = w.run('sprint-line', 'ex-d4');
  assert.equal(said(end), 'The sprint is finished: 3 of its 4 items installed. Installed: Third.', end.out);
  assert.match(end.out, /send both lines[^\n]*\n {2}The sprint is finished:[^\n]*\n {2}\(For the Chief of Staff: this is new, not a repeat\. Pass the line above to the owner word for word\.\)/);
  assert.doesNotMatch(both.out, /not a repeat|--project/);
  assert.equal(w.run(...mark(end)).code, 0);
  assert.equal(w.run('sprint-line', 'ex-d4').out, 'nothing to tell the owner');
});

test('sprint line: one that is not marked sent is raised again to the Delivery Manager', () => {
  const WD = require('./lib/watchdog.js');
  const w = world([item('ex-a1', 'Only')]);
  w.deploy('ex-a1');
  const { team } = JSON.parse(JSON.stringify({ team: JSON.parse(fs.readFileSync(path.join(w.root, '.delivery', 'team', 'team.json'), 'utf8')) }));
  const raised = (minutes, extra = {}) => WD.stalls({ beads: w.bd.list({ all: true }), team, now: new Date(Date.parse(FIRST) + minutes * 60000).toISOString(), ...extra }).stalls.filter((s) => s.kind === 'sprint-line');
  assert.deepEqual(raised(20), []);
  const [s] = raised(40);
  assert.equal(s.target, 'delivery-lead');
  assert.equal(s.due, true);
  assert.match(s.prompt, /sprint-line/);
  assert.deepEqual(raised(40, { pause: { paused: true } }), []);
  // the sprint ends and nothing prints it: the end is owed too
  w.run(...mark(w.run('sprint-line')));
  assert.deepEqual(raised(90), []);
  assert.match(s.prompt, /already sent that line, run only the told command/);
  // an end nothing printed counts from the last item finishing, not from when the install line was printed
  Object.assign(w.bd.beads.get('ex-a1'), { status: 'closed', closed_at: new Date(Date.parse(FIRST) + 100 * 60000).toISOString() });
  assert.deepEqual(raised(129), []);
  assert.match(raised(130)[0].line, /finished sprint/);
});

test('sprint line: a printed end has its own time, and comes first in a joined message', () => {
  const WD = require('./lib/watchdog.js');
  const later = item('ex-b2', 'Later', { metadata: { declared_at: '2026-12-02T00:00:00Z' } });
  const w = world([item('ex-a1', 'Earlier'), later]);
  const team = JSON.parse(fs.readFileSync(path.join(w.root, '.delivery', 'team', 'team.json'), 'utf8'));
  w.deploy('ex-b2');
  w.run(...mark(w.run('sprint-line')));
  w.deploy('ex-a1');
  Object.assign(w.bd.beads.get('ex-b2'), { status: 'closed', closed_at: FIRST });
  const printed = w.run('sprint-line', 'ex-b2');
  assert.match(said(printed), /^The sprint is finished: 1 of its 1 item installed\. Installed: Earlier\./);
  const at = Date.parse(w.bd.beads.get('ex-b2').metadata.sprint_line.endDue);
  assert.ok(at > Date.parse(w.bd.beads.get('ex-b2').metadata.sprint_line.due));
  const ends = (ms) => WD.stalls({ beads: w.bd.list({ all: true }).filter((b) => b.id === 'ex-b2'), team, now: new Date(at + ms).toISOString() }).stalls.filter((x) => x.kind === 'sprint-line');
  assert.deepEqual(ends(30 * 60000 - 1), []);
  assert.equal(ends(30 * 60000).length, 1);
});

test('sprint line: a finished sprint whose message was not sent is still told after the next one is declared', () => {
  const w = world([item('ex-a1', 'First'), item('ex-n1', 'Next', { metadata: { declared_at: undefined } })]);
  w.deploy('ex-a1');
  w.bd.beads.get('ex-a1').status = 'closed';
  assert.match(said(w.run('sprint-line', 'ex-a1')), /finished/);
  w.bd.beads.get('ex-n1').metadata.declared_at = '2026-12-02T00:00:00Z';
  assert.equal(said(w.run('sprint-line')), 'The sprint is finished: 1 of its 1 item installed. Installed: First.');
});

test('sprint line: none without a sprint, for work outside it, or while paused', () => {
  const outside = item('ex-o1', 'Outside', { metadata: { declared_at: undefined } });
  const none = world([outside]);
  assert.equal(said(none.deploy('ex-o1')), undefined);
  const w = world([item('ex-a1', 'Inside'), outside]);
  assert.match(said(w.deploy('ex-a1')), /Inside/); // printed and not sent: still not for work outside the sprint
  assert.equal(said(w.deploy('ex-o1')), undefined);
  assert.equal(w.run('sprint-line', 'ex-o1').out, 'nothing to tell the owner');
  assert.equal(w.run('told', 'ex-o1').code, 1);
  // the owner pauses the team: nothing is printed, and it is told once they resume
  const p = goalProject();
  const paused = world([item('ex-a1', 'Inside')], { root: p.root, team: JSON.parse(fs.readFileSync(path.join(none.root, '.delivery', 'team', 'team.json'), 'utf8')) });
  assert.equal(ownerSets(p, 'pause', 'paused').ok, true);
  const r = paused.deploy('ex-a1');
  assert.equal(r.code, 0, r.out);
  assert.equal(said(r), undefined);
  assert.equal(paused.run('sprint-line').out, 'nothing to tell the owner');
  assert.equal(paused.bd.beads.get('ex-a1').metadata.sprint_line, undefined);
});

test('sprint line: a cut item counts as finished', () => {
  const w = world([item('ex-a1', 'Only')]);
  const r = w.run('cut', 'ex-a1', '--record', 'dec-1', '--reason', 'not needed');
  assert.equal(said(r), 'The sprint is finished: 0 of its 1 item installed.', r.out);
});

test('sprint line: the plain name, else the title, and no id or file name in either', () => {
  const w = world([item('ex-a1', null, { title: 'Fix 459t.28 in evidence.js (ex-a1) under dec-chief-of-staff-000327, R-12' }), item('ex-b2', 'ex-b2')]);
  w.deploy('ex-a1');
  assert.equal(said(w.deploy('ex-b2')), 'Installed: Fix in under; a change with no plain name. Nothing of the sprint\'s 2 items is left to install.');
});

test('sprint line: a team served from another project gets that Chief of Staff\'s address', () => {
  const home = makeProject({ checkScript: false });
  const root = makeProject({ checkScript: false });
  const file = path.join(root, '.delivery', 'team', 'team.json');
  const team = JSON.parse(fs.readFileSync(file, 'utf8'));
  team.project = 'orchard';
  team.roles = team.roles.map((r) => (r.id === 'chief-of-staff' ? { ...r, retired: true, served_by: home } : r));
  fs.writeFileSync(file, JSON.stringify(team));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  for (const a of [['init', '-q'], ['add', '-A'], ['commit', '-qm', 'p']]) spawnSync('git', ['-C', root, ...a], { env });
  const homeTeam = JSON.parse(fs.readFileSync(path.join(home, '.delivery', 'team', 'team.json'), 'utf8'));
  const bd = memBd([item('ex-a1', 'Inside')]);
  const who = { root, team, roleId: 'delivery-lead', instance: 'delivery-lead', actor: 'dev@pc/delivery-lead', roleDir: null };
  const live = [{ ...address[0], name: 'their-chief', cwd: path.join(home, '..', `${homeTeam.project}-team`, 'chief-of-staff') }];
  const r = evidence.main(['state', 'ex-a1', 'deployed', '--sha', SHA], { bd, who, live, roster: {} });
  assert.match(r.out, /send to "their-chief"/, r.out);
  // that Chief of Staff marks it from their own project: the command names the product
  const told = mark(r);
  assert.deepEqual(told.slice(0, 3), ['told', 'ex-a1', '--project']);
  const args = [...told.slice(0, 3), root];
  const stores = { [home]: memBd([]), [root]: bd };
  const chief = (roleId, ...argv) => evidence.main(argv, { storeFor: ({ cwd }) => stores[cwd], who: { root: home, team: homeTeam, roleId, instance: roleId, actor: `dev@pc/${roleId}`, roleDir: null } });
  const without = chief('chief-of-staff', 'told', 'ex-a1');
  assert.equal(without.code, 1);
  assert.match(without.out, /add --project <its root>/);
  assert.equal(chief('delivery-lead', ...args).code, 1, 'no other role reaches another project');
  const stranger = chief('chief-of-staff', 'told', 'ex-a1', '--project', makeProject({ checkScript: false }));
  assert.equal(stranger.code, 1);
  assert.match(stranger.out, /is not a product/);
  assert.equal(bd.beads.get('ex-a1').metadata.sprint_line.installed, undefined);
  assert.equal(chief('chief-of-staff', ...args).code, 0);
  assert.ok(bd.beads.get('ex-a1').metadata.sprint_line.installed);
});

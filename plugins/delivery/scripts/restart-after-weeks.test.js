// scripts/restart-after-weeks.test.js — a team started again after weeks: eight areas with an open stop each, a red main,
// 39 claims of sessions that are gone, a bug that repairs the main, a merged story that waits for its check. The board is
// brought clean with the commands the briefs and the refusals name, each run by the role that may (testing/role-harness.js),
// and none of them is refused: two stops at once, or a claim nobody can release, would leave the team with no way out.
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { harness, evIdOf } = require('./testing/role-harness.js');
const { makeProject, planCheck, STORY } = require('./testing/gate-fixture.js');

const DM = 'delivery-lead';
const RC = 'reality-checker';
const AGO = (h) => new Date(Date.now() - h * 3600e3).toISOString();
const WEEKS = 500;
const sha = (n) => String(n).padStart(4, '0').repeat(10);
const run = (conclusion, h, id) => ({ databaseId: id, workflowName: 'nightly', event: 'push', status: 'completed', conclusion, headSha: 'b'.repeat(40), createdAt: AGO(h), updatedAt: AGO(h), url: `https://x/${id}` });
const GREEN = [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }];
const areas = Array.from({ length: 8 }, (_, i) => `area${i + 1}`);
const failedOf = (i) => `ex-vault-0n9-${i + 1}`;
const MERGED = 'ex-vault-0n9-9';

test('a team restarted after weeks: eight stopped areas, a red main and 39 dead claims are worked to a clean board, and no step is refused', () => {
  const root = makeProject({ checkScript: false });
  const beads = {};
  const story = (id, area, over = {}) => ({ id, title: `Story ${id}`, parent: 'ex-vault-ph1', labels: ['roadmap', 'phase-1', 'story'], updated_at: AGO(WEEKS), ...over,
    metadata: { surface: 'S1', area, ...(over.metadata || {}) } });
  for (let i = 0; i < 9; i++) {
    const id = `ex-vault-0n9-${i + 1}`;
    fs.writeFileSync(path.join(root, '.delivery', 'stories', `vault-0n9-${i + 1}.md`), STORY.replace('id: vault-0n9-3', `id: vault-0n9-${i + 1}`));
    beads[id] = story(id, areas[i % 8], { status: 'in_progress', assignee: `dev@pc/builder-${1 + (i % 2)}`, labels: ['roadmap', 'phase-1', 'story', 'state-merged'],
      metadata: { story: `vault-0n9-${i + 1}`, story_file: `vault-0n9-${i + 1}.md`, roadmap_ref: 'vault/roadmap.md@abc1234 phase 1', merged_pr: String(300 + i), merged_sha: sha(300 + i), authors: [{ actor: `dev@pc/builder-${1 + (i % 2)}`, role: 'builder' }] } });
    planCheck(root, beads[id]);
  }
  // 39 claims of sessions that are gone: this team's builders before the stop, and one of a host that is no more
  const dead = Array.from({ length: 39 }, (_, i) => `ex-old-${i}`);
  dead.forEach((id, i) => { beads[id] = story(id, areas[i % 8], { status: 'in_progress', assignee: ['dev@pc/builder-1', 'dev@pc/builder-2', 'dev@old/builder-7'][i % 3] }); });
  Object.assign(beads['ex-old-3'], { title: 'Compare two importers', labels: ['strategy'], parent: null });
  beads['ex-main'] = { id: 'ex-main', title: 'The nightly build fails', labels: ['bug'], updated_at: AGO(WEEKS), metadata: { area: areas[0] } };
  const prs = {};
  const pr = (n, bead, inst) => { prs[n] = { headRefOid: sha(n), headRefName: `team/${inst}`, mergeable: 'MERGEABLE', statusCheckRollup: GREEN, files: [{ path: `src/f${n}.js`, additions: 20, deletions: 3 }], title: `Fix ${bead}`, body: `Fixes it.\n\nRefs ${bead}\nDoc-impact: none (a test fixture)` }; };
  const builder = (i) => `builder-${1 + (i % 2)}`;
  areas.forEach((a, i) => pr(501 + i, `ex-fix-${i}`, builder(i)));
  pr(500, 'ex-main', 'builder-2');
  const h = harness({ root, beads, prs, runs: [run('failure', WEEKS, 11)] });

  let steps = 0;
  const step = (inst, command) => {
    steps++;
    const r = h.bash(inst, command);
    assert.equal(r.deny, null, `${inst}: ${command}\n${r.deny}`);
    assert.equal(r.code, 0, `${inst}: ${command}\n${r.out}`);
    return r.out;
  };
  const S = (name, args) => `${h.script(name)} ${args}`;
  let files = 0;
  const capture = (id) => {
    const f = path.join(root, '.delivery', 'evidence', 'artifacts', id, `run-${++files}.txt`);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, `what the chat showed, run ${files}`);
    return f;
  };
  const record = (id, n, result, version) => S('reality-check.js', `run-record ${id} --criterion ${n} --result ${result} --artifact ${capture(id)} --observed-version ${version}`);

  // as the team was left: each area's story was deployed and failed its check, which stopped the area
  const evs = areas.map((a, i) => {
    step(DM, `${S('evidence.js', `state ${failedOf(i)} deployed --sha ${sha(400 + i)} --version v1`)} && ${S('reality-check.js', `plan ${failedOf(i)}`)}`);
    return evIdOf(step(RC, record(failedOf(i), 1, 'fail', 'v1')));
  });
  for (const id of [...dead, ...areas.map((a, i) => failedOf(i))]) h.setBead(id, (b) => { b.updated_at = AGO(WEEKS); });
  const refused = (inst, command, why) => assert.match(h.bash(inst, command, { run: false }).deny || '', why, command);
  h.setBead('ex-old-38', (b) => { b.status = 'open'; b.assignee = ''; });
  refused('builder-1', 'bd update ex-old-38 --claim', /area area7 is stopped/);
  h.setBead('ex-old-38', (b) => { b.status = 'in_progress'; b.assignee = 'dev@old/builder-7'; });
  steps = 0;

  // ---- 1. the dead claims ----
  step(DM, S('andon.js', 'show'));
  step('builder-1', 'bd update ex-old-0 --claim'); // its own, from before
  step('progress-observer', 'bd update ex-old-2 --append-notes "holder gone since the restart" --status open');
  step('progress-observer', `bd update ${dead.slice(4, 13).join(' ')} --append-notes "holder gone since the restart" --status open`);
  step('product-manager', 'bd close ex-old-3 --reason "superseded while the team was away"');
  step(DM, S('watchdog.js', 'pass --record'));
  step(DM, 'bd update ex-old-1 --append-notes "handed over" --assignee dev@pc/builder-1'); // started work changes hands under its stop
  step('builder-1', 'bd update ex-old-1 --claim');
  step(DM, `for id in ${dead.slice(13).join(' ')}; do bd update $id --status open --assignee ""; done`);

  // ---- 2. the main, repaired by a bug bead that lies in a stopped area ----
  const a3Of = (out) => /^(a3-[a-z0-9-]+):/m.exec(out)[1];
  const mainA3 = a3Of(step(DM, S('a3.js', "new --trigger ci:main --problem 'The nightly build on main fails since the last merge.'")));
  step(DM, `bd update ex-main --metadata '{"a3":"${mainA3}"}'`);
  const sections = (what) => `--evidence 'The failed run named in the trigger of this record.' --expected 'The ${what} is there after every import.' --cause 'The ${what} was read before the job that writes it had ended.' --class 'Every reader of the ${what} took its state too early.' --countermeasure 'All readers of the ${what} wait for the job; a test holds each to it.' --check 'The ${what} is right on the build that holds the fix.'`;
  const land = (n, bead, inst) => {
    step(DM, `bd update ${bead} --assignee dev@pc/${inst}`);
    step(inst, `bd update ${bead} --claim`);
    step(inst, `bd create 'A test that holds it' --parent ${bead}`); // bd copies the parent's labels to it
    step(inst, `bd update ${bead}.1 --claim`);
    step(inst, `bd close ${bead}.1 --reason 'in PR ${n}'`);
    step(DM, `${S('review.js', `request ${n} --reviewer agent-1`)} && ${S('review.js', `record ${n} --head ${sha(n)} --result pass --by agent-1 --summary 'the test fails before the fix; 41 passed'`)}`);
    step(DM, `gh pr merge ${n} -R example/example --match-head-commit ${sha(n)} --squash`);
    step(DM, S('merge-gate.js', `merged ${n}`));
  };
  land(500, 'ex-main', 'builder-2');
  h.setRuns([run('success', 0.1, 12), run('failure', WEEKS, 11)]);
  step(DM, `${S('a3.js', `close ${mainA3} --fix ex-main --proof 12 ${sections('nightly result')}`)} && bd close ex-main --reason 'main is green'`);

  // ---- 3. the merged story that waited for its check, in an area that is still stopped ----
  const check = (id, version, at) => {
    step(DM, `${S('evidence.js', `state ${id} deployed --sha ${at} --version ${version}`)} && ${S('reality-check.js', `plan ${id}`)}`);
    const rc = `${id}-rc-${at.slice(0, 7)}`;
    step(RC, `bd update ${rc} --claim`);
    const out = step(RC, `${record(id, 1, 'pass', version)} && ${record(id, 2, 'pass', version)}`);
    step(RC, `bd close ${rc} --reason 'criteria 1 and 2 pass'`);
    return evIdOf(out);
  };
  check(MERGED, 'v2', sha(600));
  step(DM, `bd close ${MERGED} --reason 'checked on the app'`);

  // ---- 4. each area: its A3, a linked fix, the proof, the close ----
  areas.forEach((area, i) => {
    const a3 = a3Of(step(RC, S('a3.js', `new --trigger andon:${evs[i]} --problem 'The import of ${area} showed no card count in the chat.'`)));
    step(DM, `bd create --id ex-fix-${i} --title 'The count of ${area}' --labels bug --metadata '{"fixes":"${evs[i]}","area":"${area}"}'`);
    land(501 + i, `ex-fix-${i}`, builder(i));
    const proof = check(failedOf(i), 'v3', sha(700 + i));
    step(DM, `${S('a3.js', `close ${a3} --fix ex-fix-${i} --proof ${proof} ${sections(`count of ${area}`)}`)} && bd close ex-fix-${i} --reason 'proved by ${proof}'`);
    step(DM, `bd close ${failedOf(i)} --reason 'checked on the app'`);
  });

  // ---- the board ----
  const AN = require('./lib/andon.js');
  const { issues } = h.db();
  assert.deepEqual(AN.areaStops(root, { beadOf: (id) => issues[id] || null }), [], 'no area is stopped');
  assert.deepEqual(AN.a3s(root).filter((a) => !a.closed), [], 'no A3 is open');
  for (const id of [MERGED, 'ex-main', ...areas.map((a, i) => failedOf(i)), ...areas.map((a, i) => `ex-fix-${i}`)]) assert.equal(issues[id].status, 'closed', id);
  assert.deepEqual(Object.values(issues).filter((b) => b.status === 'in_progress').map((b) => [b.id, b.assignee]), [['ex-old-0', 'dev@pc/builder-1'], ['ex-old-1', 'dev@pc/builder-1']], 'what is in progress is with a builder that is here');
  step('builder-2', `bd update ${dead.filter((id, i) => i > 1 && i !== 3).join(' ')} --claim`); // and everything else may start
  assert.ok(steps > 100, `${steps} steps`);
});

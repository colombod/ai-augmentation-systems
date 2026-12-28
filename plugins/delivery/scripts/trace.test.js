// scripts/trace.test.js — from each requirement of the plans to its proof (lib/trace.js, trace.js): one case for each
// answer and each refusal, and for each form that is read or named as not read.
// Run with: node scripts/testing/run-tests.js scripts/trace.test.js
require('./testing/role-env.js').clearRoleEnv();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const G = require('./lib/gates.js');
const E = require('./evidence.js');
const T = require('./lib/trace.js');
const cli = require('./trace.js');
const { makeProject, planCheck, storyBead, shipped, memBd } = require('./testing/gate-fixture.js');

const PLAN = `# PRD: vault

## Functional requirements

| ID | Requirement | Scenario | Priority |
| :-- | :-- | :-- | :-- |
| FR-1 | A player imports a collection | S-1 | must |
| FR-2 | A player sorts a collection | S-1 | must |

## Out of scope

Lending.
`;
const plan = (...rows) => PLAN.replace(/\| FR-2 .*\n/, `${rows.map(([id, text]) => `| ${id} | ${text} | S-1 | must |`).join('\n')}\n`);
const story = (id, requirements, { status = 'ready', epic = 'vault', criteria = ['A player drops a file and sees how many cards came in.'], more = '', field = `requirements: ${requirements}\n` } = {}) => `---
id: ${id}
title: Story ${id}
status: ${status}
phase: 1
surface: S1
epic: ${epic}
${field}size: M
---

## Acceptance criteria

${criteria.map((c, i) => `${i + 1}. ${c}\n   - Probe: the chat shows it; where: S1; by: reality-check`).join('\n')}
${more}`;

const put = (root, rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
// stories: { id: text }; an item "ex-<id>" carries each story unless `items` says otherwise
function world({ prd = PLAN, stories = {}, items, files = {} } = {}) {
  const root = makeProject({ checkScript: false });
  fs.rmSync(path.join(root, '.delivery', 'stories', 'vault-0n9-3.md'));
  if (prd !== null) put(root, '.delivery/initiatives/vault/prd.md', prd);
  for (const [id, text] of Object.entries(stories)) put(root, `.delivery/stories/${id}.md`, text);
  for (const [rel, text] of Object.entries(files)) put(root, rel, text);
  const beads = items || Object.keys(stories).map((id) => item(id));
  for (const b of beads) if (b.metadata.story_file && fs.existsSync(path.join(root, '.delivery', 'stories', b.metadata.story_file))) planCheck(root, b);
  const mem = memBd(beads);
  const bd = { ...mem, list: (o) => mem.list(o).map((b) => ((b.labels || []).includes('state-verified') ? { ...b, proven: G.provenAt(root, b) } : b)) };
  const team = JSON.parse(fs.readFileSync(path.join(root, '.delivery', 'team', 'team.json'), 'utf8'));
  return { root, mem, bd, team };
}
const AT = { merged_at: '2026-10-10T08:00:00Z', deployed_at: '2026-10-11T08:00:00Z', merged_pr: '7', merged_sha: 'abcdef1', deployed_sha: 'abcdef1' };
function item(id, ...states) {
  const metadata = { story_file: `${id}.md` };
  if (states.includes('merged')) Object.assign(metadata, { merged_at: AT.merged_at, merged_pr: AT.merged_pr, merged_sha: AT.merged_sha });
  if (states.includes('deployed')) Object.assign(metadata, { deployed_at: AT.deployed_at, deployed_sha: AT.deployed_sha });
  return shipped(storyBead({ id: `ex-${id}`, title: `Item ${id}`, metadata }), ...states);
}
const loose = (id, description, over = {}, ...states) => {
  const b = item('none', ...states);
  return { ...b, id, description, ...over, metadata: { ...b.metadata, story_file: undefined, ...(over.metadata || {}) } };
};
const owners = (root, id) => ({ ok: true, notes: [], chain: [{ kind: 'record', id, quote: 'yes', scope: { beads: [], labels: [], initiatives: [] } }, { kind: 'input', source: 'human', text: 'yes' }] });
// pass rows for every criterion, written the way the Reality Checker's command writes them; the mark follows by itself
function prove(w, id, result = 'pass') {
  const n = require('./lib/gate-context.js').gateInputs(w.root, w.mem.show(id), { team: w.team }).checkStory.criteria.length;
  for (let i = 1; i <= n; i++) {
    const r = E.main(['add', id, '--criterion', String(i), '--result', result, '--surface', 'S1', '--sha', AT.deployed_sha, '--record', 'dec-delivery-lead-000001'],
      { cwd: w.root, env: process.env, bd: w.bd, who: { root: w.root, team: w.team, roleId: 'delivery-lead', instance: 'delivery-lead', actor: 'dev@pc/delivery-lead', roleDir: null }, now: '2026-10-12T08:00:00Z', verifyRecord: owners });
    assert.equal(r.code, 0, r.out);
  }
}
const run = (w, ...argv) => cli.main(argv, { bd: w.bd, who: { root: w.root, team: w.team }, verifyRecord: owners });
const traced = (w, ...more) => { const r = run(w, 'requirements', '--json', ...more); assert.equal(r.code, 0, r.out); return JSON.parse(r.out); };
const req = (w, key) => { const [init, id] = key.split('/'); return traced(w).initiatives.find((i) => i.name === init).requirements.find((r) => r.id === id); };
const answers = (w, init = 'vault') => Object.fromEntries(traced(w).initiatives.find((i) => i.name === init).requirements.map((r) => [r.id, r.answer]));
const unread = (w) => traced(w).notRead.map((n) => `${n.file}: ${n.why}`).join('\n');

// ---------- the answers ----------

test('trace: proven names the story, the item, the merge and the pass rows', () => {
  const w = world({ stories: { 'vault-01': story('vault-01', '[FR-1]') }, items: [item('vault-01', 'merged', 'deployed')] });
  prove(w, 'ex-vault-01');
  const r = req(w, 'vault/FR-1');
  assert.equal(r.answer, 'proven');
  assert.equal(r.missing, null);
  assert.equal(r.at, '.delivery/initiatives/vault/prd.md:7');
  assert.deepEqual([r.pieces[0].story, r.pieces[0].item, r.pieces[0].merge, r.pieces[0].proof], ['vault-01', 'ex-vault-01', { commit: 'abcdef1', pr: '7' }, { rows: ['ev-ex-vault-01-1'], passed: 1, waived: 0, total: 1 }]);
  assert.match(run(w, 'requirements').out, /FR-1 {2}proven .*\n {4}proven: story vault-01 -> item ex-vault-01 -> merge abcdef1 \(PR 7\) -> live at abcdef1 -> proof ev-ex-vault-01-1 \(1 of 1 criteria\)/);
});

test('trace: live, where nothing counts as a pass yet', () => {
  const w = world({ stories: { 'vault-01': story('vault-01', '[FR-1]') }, items: [item('vault-01', 'merged', 'deployed')] });
  assert.equal(req(w, 'vault/FR-1').answer, 'live');
  assert.match(req(w, 'vault/FR-1').missing, /ex-vault-01 is live and not marked checked \(criterion 1: no pass row/);
  prove(w, 'ex-vault-01', 'fail');
  assert.equal(req(w, 'vault/FR-1').answer, 'live');
});

test('trace: a checked mark is not proof where its rows cannot be read or do not count', () => {
  const w = world({ stories: { 'vault-01': story('vault-01', '[FR-1]') }, items: [item('vault-01', 'merged', 'deployed')] });
  prove(w, 'ex-vault-01');
  fs.rmSync(G.evidenceFile(w.root, 'ex-vault-01'));
  const r = req(w, 'vault/FR-1');
  assert.equal(r.answer, 'live');
  assert.match(r.missing, /is marked checked, and no pass rows here count for it/);
});

test('trace: merged, and started, each with the link that is missing', () => {
  const stories = { 'vault-01': story('vault-01', '[FR-1]'), 'vault-02': story('vault-02', '[FR-2]') };
  const w = world({ stories, items: [item('vault-01', 'merged'), item('vault-02')] });
  assert.deepEqual(answers(w), { 'FR-1': 'merged', 'FR-2': 'started' });
  assert.match(req(w, 'vault/FR-1').missing, /is merged and has no deploy recorded/);
  assert.match(req(w, 'vault/FR-2').missing, /ex-vault-02 has no merge recorded/);
  // a label with no record behind it is no merge
  w.mem.beads.get('ex-vault-02').labels.push('state-merged');
  assert.match(req(w, 'vault/FR-2').missing, /no merge recorded \(labelled merged, no record\)/);
});

test('trace: a story with no item is started, whatever its own status says', () => {
  const w = world({ stories: { 'vault-01': story('vault-01', '[FR-1]', { status: 'done' }) }, items: [] });
  assert.equal(req(w, 'vault/FR-1').answer, 'started');
  assert.equal(req(w, 'vault/FR-1').missing, 'no item carries story vault-01, which says it is done');
});

test('trace: nothing, where no story names it, or only one that is superseded or cut', () => {
  const stories = { 'vault-01': story('vault-01', '[FR-1]', { status: 'superseded' }), 'vault-02': story('vault-02', '[FR-3]') };
  const w = world({ prd: plan(['FR-2', 'Sort'], ['FR-3', 'Print']), stories, items: [item('vault-02', 'cut')] });
  assert.deepEqual(answers(w), { 'FR-1': 'nothing', 'FR-2': 'nothing', 'FR-3': 'nothing' });
  assert.equal(req(w, 'vault/FR-2').missing, 'no story names it');
  assert.match(req(w, 'vault/FR-1').missing, /story vault-01 names it and is superseded/);
  assert.match(req(w, 'vault/FR-3').missing, /item ex-vault-02 of story vault-02 is cut/);
});

test('trace: dropped only where the plan\'s own section says so, and not over work that is merged', () => {
  const prd = plan(['FR-2', 'Sort'], ['FR-3', 'Print'], ['FR-4', 'Lend'], ['FR-5', 'Scan'], ['FR-6', 'Trade'], ['FR-7', 'Mail'], ['FR-8', 'Fax'])
    .replace('Lending.', '- `FR-1` — not this year\n- FR-3–FR-4: later\n- Doing FR-5 for other shops\n- `FR-6`\'s second form\n\n## Risks\n\n- FR-2: hard');
  const prioritization = '### Explicitly not doing\n\n| FR | Reason | Owner\'s record (required) |\n| :-- | :-- | :-- |\n| FR-7 | too dear | |\n| FR-8 | too old | dec-chief-of-staff-12 |\n';
  const w = world({ prd, stories: { 'vault-01': story('vault-01', '[FR-1, FR-3]') }, items: [item('vault-01')], files: { '.delivery/initiatives/vault/prioritization.md': prioritization } });
  assert.deepEqual(answers(w), { 'FR-1': 'dropped', 'FR-2': 'nothing', 'FR-3': 'dropped', 'FR-4': 'dropped', 'FR-5': 'nothing', 'FR-6': 'nothing', 'FR-7': 'nothing', 'FR-8': 'dropped' });
  assert.match(req(w, 'vault/FR-1').dropped, /prd\.md:18$/);
  assert.match(unread(w), /names it in passing, so it drops nothing/);
  assert.match(unread(w), /proposed as not done, with no owner's record/);
  Object.assign(w.mem.beads.get('ex-vault-01'), item('vault-01', 'merged'));
  assert.equal(answers(w)['FR-1'], 'merged');
});

test('trace: a requirement is as far as its least piece', () => {
  const stories = { 'vault-01': story('vault-01', '[FR-1, FR-2]'), 'vault-02': story('vault-02', '[FR-1]') };
  const w = world({ stories, items: [item('vault-01', 'merged', 'deployed'), item('vault-02')] });
  prove(w, 'ex-vault-01');
  assert.deepEqual(answers(w), { 'FR-1': 'merged', 'FR-2': 'proven' });
  assert.equal(req(w, 'vault/FR-1').missing, 'item ex-vault-02 has no merge recorded');
  Object.assign(w.mem.beads.get('ex-vault-02'), item('vault-02', 'merged', 'deployed'));
  assert.equal(answers(w)['FR-1'], 'live');
});

test('trace: proven of a requirement written in several points says that their cover is not recorded', () => {
  const w = world({ prd: '### F1. Capture\n1. one\n2. two\n\n### F2. Sort\n1. one\n', stories: { 'vault-01': story('vault-01', '[F1, F2]') }, items: [item('vault-01', 'merged', 'deployed')] });
  prove(w, 'ex-vault-01');
  const { out } = run(w, 'requirements');
  assert.match(out, /Overall: 2 requirements: 2 proven \(1 written in several points, and whether the stories cover them all is not recorded\)/);
  assert.match(out, /F1 {2}proven .*\n.*\n {4}the plan lists 2 points under it/);
});

// ---------- the forms ----------

test('trace: the three forms a plan defines a requirement in, and nothing else', () => {
  const list = T.requirementsOf('# P\n\n- `TR-1` — starts again\n  by itself\n- `S-1` — a scenario\n\n```\n- `TR-8` — an example\n```\n\n## Assumptions\n\n- `TR-9` — not one\n');
  assert.deepEqual(list.reqs.map((r) => [r.id, r.line]), [['TR-1', 3]]);
  const heads = T.requirementsOf('### F1. Capture\n1. one\n2. two\n\n**F1a. A part.**\n\n### F12. Later\n\n### S-1: a scenario\n');
  assert.deepEqual(heads.reqs.map((r) => [r.id, r.text, r.points]), [['F1', 'Capture', 2], ['F12', 'Later', 0]]);
  assert.deepEqual(heads.parts, [{ id: 'F1a', of: 'F1', line: 5 }]);
  // a table of checks repeats the ids of the table of requirements, and so do the scenarios
  const both = T.requirementsOf(`${PLAN}\n| ID | Check |\n| :-- | :-- |\n| FR-1 | test |\n\n- \`FR-1\` — said again\n`);
  assert.deepEqual([both.reqs.map((r) => r.id), both.twice], [['FR-1', 'FR-2'], []]);
  assert.match(T.requirementsOf(PLAN.replace('FR-2', 'the second')).unread[0].why, /no requirement id: "the second"/);
});

test('trace: spans of ids are written out', () => {
  assert.deepEqual(T.idsIn('`FR-1`–`FR-3`, FR-5..7 and FR-9/10, F2; not XFR or FR'), ['FR-1', 'FR-2', 'FR-3', 'FR-5', 'FR-6', 'FR-7', 'FR-9', 'FR-10', 'F2']);
});

test('trace: every form a story names its requirements in', () => {
  const names = (text) => { const n = T.namedBy(text); return [...n.field, ...n.tags]; };
  assert.deepEqual(names(story('a', '[FR-1, FR-2] # two of them')), ['FR-1', 'FR-2']);
  assert.deepEqual(names(story('a', '[FR-1–FR-3]')), ['FR-1', 'FR-2', 'FR-3']);
  assert.deepEqual(names(story('a', '', { field: 'requirements:\n  - FR-1\n  - other/FR-2\n' })), ['FR-1', 'other/FR-2']);
  assert.deepEqual(names(story('a', '', { field: '', more: '\n**Requirements:** FR-1, FR-2\n' })), ['FR-1', 'FR-2']);
  assert.deepEqual(names(story('a', '[]', { criteria: ['`FR-1`/`FR-2` — a player sees it.', 'A player sees more. `FR-3`', '`FR-4`\'s old form is seen, as in `FR-5`.'] })), ['FR-1', 'FR-2', 'FR-3']);
  assert.deepEqual(T.namedBy(story('a', '[ex-9, FR-1 and more]')).odd, ['ex-9', 'FR-1 and more']);
});

test('trace: a name in a form that is not read is "not read", never "nothing"', () => {
  const stories = {
    'vault-01': story('vault-01', '[ex-9]', { more: '\n## Context\n\nBuilds FR-1.\n\n## Out of scope\n\nFR-4 is not here.\n' }),
    'vault-02': story('vault-02', '[]', { criteria: ['A player sees what FR-2 asks.'] }),
    'vault-03': story('vault-03', '[]', { more: '\n## Context\n\nFR-3 comes later.\n' }),
  };
  const w = world({ prd: plan(['FR-2', 'Sort'], ['FR-3', 'Print'], ['FR-4', 'Lend']), stories });
  assert.deepEqual(answers(w), { 'FR-1': 'not read', 'FR-2': 'not read', 'FR-3': 'nothing', 'FR-4': 'nothing' });
  assert.match(req(w, 'vault/FR-1').missing, /named by \.delivery\/stories\/vault-01\.md, not in a form that is read/);
  assert.deepEqual(req(w, 'vault/FR-3').mentioned, ['.delivery/stories/vault-03.md']);
  assert.match(unread(w), /requirements: ex-9 \(no requirement id\)/);
});

test('trace: an item with no story names a requirement at the head of its own criteria', () => {
  const init = { metadata: { initiative: 'vault', evidence_head: undefined } };
  const items = [loose('ex-1', 'Import. Done when: FR-1 a player sees the count; FR-2 a player sees the order.', init, 'merged'),
    loose('ex-2', 'Covers criteria FR-3..FR-4 (all of them).', init), loose('ex-3', 'After FR-5.', init), loose('ex-4', 'Done when: FR-1 is seen.', {})];
  delete items[3].metadata.roadmap_ref;
  const w = world({ prd: plan(['FR-2', 'Sort'], ['FR-3', 'Print'], ['FR-4', 'Lend'], ['FR-5', 'Scan']), items, files: { '.delivery/initiatives/other/prd.md': PLAN } });
  assert.deepEqual(answers(w), { 'FR-1': 'merged', 'FR-2': 'merged', 'FR-3': 'not read', 'FR-4': 'not read', 'FR-5': 'nothing' });
  assert.deepEqual(req(w, 'vault/FR-5').mentioned, ['item ex-3']);
  assert.match(unread(w), /item ex-4: it writes FR-1 and names no initiative; other, vault each have one/);
});

test('trace: ids repeat across initiatives, and a story counts for its own', () => {
  const files = { '.delivery/initiatives/other/prd.md': PLAN, '.delivery/initiatives/other/stories/x-1.md': story('x-1', '[FR-1, vault/FR-2]', { epic: 'vault' }), '.delivery/initiatives/bare/brief.md': '# B\n', '.delivery/initiatives/prose/prd.md': '# P\n\nIt must be quick.\n' };
  const w = world({ files });
  assert.deepEqual(answers(w, 'other'), { 'FR-1': 'started', 'FR-2': 'nothing' });
  assert.deepEqual(answers(w, 'vault'), { 'FR-1': 'nothing', 'FR-2': 'started' });
  assert.match(unread(w), /initiatives\/bare: the initiative has no prd\.md/);
  assert.match(unread(w), /prose\/prd\.md: no requirement in a form that is read/);
  const one = traced(w, '--initiative', 'other');
  assert.deepEqual([one.initiatives.map((i) => i.name), one.totals.all, one.totals.started], [['other'], 2, 1]);
  assert.equal(traced(w).totals.all, 4);
});

// ---------- the refusals ----------

test('trace check: nothing to put right', () => {
  const w = world({ stories: { 'vault-01': story('vault-01', '[FR-1]') } });
  const r = run(w, 'check');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /2 requirements: 1 started, 1 nothing;/);
  assert.match(r.out, /What this cannot know:\n {2}- that a check tests the right thing/);
});

test('trace check: a story that names a requirement which is not there is refused; a superseded one is only told', () => {
  const w = world({ stories: { 'vault-01': story('vault-01', '[FR-1, FR-77]') } });
  const r = run(w, 'check');
  assert.equal(r.code, 1);
  assert.match(r.out, /vault-01\.md names vault\/FR-77, and \.delivery\/initiatives\/vault\/prd\.md has no such requirement/);
  put(w.root, '.delivery/stories/vault-01.md', story('vault-01', '[FR-1, FR-77]', { status: 'superseded' }));
  assert.equal(run(w, 'check').code, 0);
  assert.match(unread(w), /it names FR-77, .*\(the story is superseded\)/);
  put(w.root, '.delivery/stories/vault-01.md', story('vault-01', '[FR-1]'));
  fs.rmSync(path.join(w.root, '.delivery/initiatives/vault/prd.md'));
  assert.match(run(w, 'check').out, /names vault\/FR-1, and the initiative vault has no plan with requirements/);
});

test('trace check: an id defined twice inside one plan is refused', () => {
  const r = run(world({ prd: plan(['FR-1', 'Again']) }), 'check');
  assert.equal(r.code, 1);
  assert.match(r.out, /vault\/FR-1 is defined more than once in .*prd\.md \(lines 7, 8\)/);
});

test('trace check: an item closed as done with no proof is refused; a proven, a cut and an open one are not', () => {
  const w = world({ stories: { 'vault-01': story('vault-01', '[FR-1]') }, items: [item('vault-01', 'merged', 'deployed')] });
  assert.equal(run(w, 'check').code, 0);
  w.mem.beads.get('ex-vault-01').status = 'closed';
  const r = run(w, 'check');
  assert.equal(r.code, 1);
  assert.match(r.out, /item ex-vault-01 is closed as done for vault\/FR-1, with no proof: item ex-vault-01 is live and not marked checked/);
  prove(w, 'ex-vault-01');
  assert.equal(run(w, 'check').code, 0);
  const cut = item('vault-01', 'cut'); cut.status = 'closed';
  assert.equal(run(world({ stories: { 'vault-01': story('vault-01', '[FR-1]') }, items: [cut] }), 'check').code, 0);
});

test('trace: a tracker that does not answer, an unknown initiative and a mistyped command say nothing of any requirement', () => {
  const w = world();
  const dead = cli.main(['requirements'], { bd: { list() { throw new Error('bd: database is locked'); } }, who: { root: w.root, team: w.team } });
  assert.equal(dead.code, 2);
  assert.match(dead.out, /the tracker did not answer, so nothing is said of any requirement/);
  assert.throws(() => run(w, 'check', '--initiative', 'none'), /no initiative none \(there are: vault\)/);
  for (const argv of [[], ['show'], ['check', 'x'], ['check', '--initiative'], ['check', '--jso']]) assert.equal(run(w, ...argv).code, 2, argv.join(' '));
});

// ---------- the same files, the same answer; nothing written ----------

test('trace: the same commit and records give the same output, in any order of the tracker, and nothing is written', () => {
  const stories = { 'vault-01': story('vault-01', '[FR-1]'), 'vault-02': story('vault-02', '[FR-1, FR-2]') };
  const w = world({ stories, items: [item('vault-01', 'merged', 'deployed'), item('vault-02', 'merged')] });
  prove(w, 'ex-vault-01');
  const git = (...a) => execFileSync('git', ['-C', w.root, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-q', '-m', 'plan');
  const files = () => execFileSync('find', [w.root, '-type', 'f', '-printf', '%P %s %T@\n'], { encoding: 'utf8' }).split('\n').sort().join('\n');
  // a file with a new time and the same words is what makes git write its index at a plain `git status`
  fs.utimesSync(path.join(w.root, '.delivery/stories/vault-02.md'), 1000000000, 1000000000);
  const before = files();
  const list = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'trace-items-')), 'items.json');
  fs.writeFileSync(list, JSON.stringify(w.mem.list()));
  const ran = (...argv) => cli.main([...argv, '--project', w.root, '--items', list], { env: {}, verifyRecord: owners });
  const first = ran('requirements');
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, new RegExp(`read at commit ${git('rev-parse', 'HEAD').slice(0, 12)}; records [0-9a-f]{12}`));
  assert.match(first.out, /Overall: 2 requirements: 2 merged\n/);
  fs.writeFileSync(list, JSON.stringify(w.mem.list().reverse()));
  assert.equal(ran('requirements').out, first.out);
  assert.equal(files(), before, 'the project is as it was, git\'s index included');
  fs.appendFileSync(path.join(w.root, '.delivery/stories/vault-01.md'), '\n');
  assert.match(ran('check').out, /with 1 plan and story files changed since/);
});

test('trace: the capabilities of a merge are added by a lookup that is handed in, and change no answer', () => {
  const stories = { 'vault-01': story('vault-01', '[FR-1]'), 'vault-02': story('vault-02', '[FR-2]') };
  const t = traced(world({ stories, items: [item('vault-01', 'merged'), item('vault-02')] }));
  const asked = [];
  const got = T.withCapabilities(t, (m) => { asked.push(m); return ['sorting', 'import', 'import']; });
  assert.deepEqual(asked, [{ item: 'ex-vault-01', commit: 'abcdef1', pr: '7' }]);
  const reqs = got.initiatives[0].requirements;
  assert.deepEqual([reqs[0].answer, reqs[0].pieces[0].capabilities, 'capabilities' in reqs[1].pieces[0]], ['merged', ['import', 'sorting'], false]);
  assert.equal(T.withCapabilities(t, () => null).initiatives[0].requirements[0].pieces[0].capabilities, null);
});

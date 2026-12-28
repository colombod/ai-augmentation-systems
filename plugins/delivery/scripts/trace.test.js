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
// the scope the item was made ready with: the story as it stands now
const ready = (root, b) => { b.metadata.ready_hash = G.storyHash(G.parseStory(fs.readFileSync(path.join(root, '.delivery', 'stories', b.metadata.story_file), 'utf8'))); };
// stories: { id: text }; an item "ex-<id>" carries each story unless `items` says otherwise
function world({ prd = PLAN, stories = {}, items, files = {} } = {}) {
  const root = makeProject({ checkScript: false });
  fs.rmSync(path.join(root, '.delivery', 'stories', 'vault-0n9-3.md'));
  if (prd !== null) put(root, '.delivery/initiatives/vault/prd.md', prd);
  for (const [id, text] of Object.entries(stories)) put(root, `.delivery/stories/${id}.md`, text);
  for (const [rel, text] of Object.entries(files)) put(root, rel, text);
  const beads = items || Object.keys(stories).map((id) => item(id));
  for (const b of beads) if (b.metadata.story_file && fs.existsSync(path.join(root, '.delivery', 'stories', b.metadata.story_file))) {
    planCheck(root, b);
    ready(root, b);
  }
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
  // done, so it is closed: an item that is still open is not finished
  if (result === 'pass') w.mem.beads.get(id).status = 'closed';
}
const run = (w, ...argv) => cli.main(argv, { bd: w.bd, who: { root: w.root, team: w.team }, verifyRecord: owners });
const traced = (w, ...more) => { const r = run(w, 'requirements', '--json', ...more); assert.equal(r.code, 0, r.out); return JSON.parse(r.out); };
const req = (w, key) => { const [init, id] = key.split('/'); return traced(w).initiatives.find((i) => i.name === init).requirements.find((r) => r.id === id); };
const reqs = (text) => T.requirementsOf(text);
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

test('trace: a story with no item is started', () => {
  const w = world({ stories: { 'vault-01': story('vault-01', '[FR-1]') }, items: [] });
  assert.equal(req(w, 'vault/FR-1').answer, 'started');
  assert.equal(req(w, 'vault/FR-1').missing, 'no item carries story vault-01');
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

// ---------- the points of a requirement ----------

const POINTED = '### F1. Capture\n1. one\n2. two\n3. three\n\n### F2. Sort\n1. one\n';
const DONE = ['merged', 'deployed'];

test('trace: a bare id of a requirement written in several points is in part, however well it is proven', () => {
  const w = world({ prd: POINTED, stories: { 'vault-01': story('vault-01', '[F1, F2]') }, items: [item('vault-01', ...DONE)] });
  prove(w, 'ex-vault-01');
  assert.deepEqual(answers(w), { F1: 'in part', F2: 'proven' });
  const r = req(w, 'vault/F1');
  assert.deepEqual(r.points.map((x) => [x.id, x.text, x.line, x.answer]), [['F1.1', 'one', 2, 'no story'], ['F1.2', 'two', 3, 'no story'], ['F1.3', 'three', 4, 'no story']]);
  assert.equal(r.missing, 'points with no story: F1.1, F1.2, F1.3 (vault-01 names F1 and no point of it)');
  assert.equal(req(w, 'vault/F2').points, undefined);
  const { out } = run(w, 'requirements');
  assert.match(out, /Overall: 2 requirements: 1 proven, 1 in part\n/);
  assert.match(out, /F1 {2}in part .*\n {4}proven: story vault-01 -> .*\n {4}points with no story: F1\.1, F1\.2, F1\.3\n/);
});

test('trace: proven only when each point is named and proven; till then in part, with what is left', () => {
  const stories = { 'vault-01': story('vault-01', '[F1.1, F1.2]'), 'vault-02': story('vault-02', '[F1]') };
  const w = world({ prd: POINTED, stories, items: [item('vault-01', ...DONE), item('vault-02')] });
  assert.equal(answers(w).F1, 'merged');
  prove(w, 'ex-vault-01');
  assert.equal(answers(w).F1, 'in part');
  assert.match(run(w, 'requirements').out, /story vault-01 \(F1\.1, F1\.2\) -> .*\n.*\n {4}points: F1\.1 proven, F1\.2 proven\n {4}points with no story: F1\.3\n/);
  put(w.root, '.delivery/stories/vault-02.md', story('vault-02', '[F1.2, F1.3]'));
  assert.deepEqual(req(w, 'vault/F1').points.map((x) => x.answer), ['proven', 'started', 'started']);
  assert.equal(req(w, 'vault/F1').missing, 'item ex-vault-02 has no merge recorded');
  const all = world({ prd: POINTED, stories: { 'vault-01': story('vault-01', '[F1.1-3]') }, items: [item('vault-01', ...DONE)] });
  prove(all, 'ex-vault-01');
  assert.equal(req(all, 'vault/F1').answer, 'proven');
  assert.equal(req(all, 'vault/F1').missing, null);
});

test('trace: a criterion names a point too, and a point that is not in the plan is refused', () => {
  const w = world({ prd: POINTED, stories: { 'vault-01': story('vault-01', '[F1]', { criteria: ['`F1.2` — two is seen.'] }), 'vault-02': story('vault-02', '[F1.9]') } });
  assert.deepEqual(req(w, 'vault/F1').points.map((x) => x.answer), ['no story', 'started', 'no story']);
  const r = run(w, 'check');
  assert.equal(r.code, 1);
  assert.match(r.out, /vault-02\.md names vault\/F1\.9, and .*prd\.md has no such point/);
});

test('trace: the forms points are written in', () => {
  const ids = (text) => T.requirementsOf(text).reqs.map((r) => [r.id, ...r.points.map((x) => x.id)].join(' '));
  assert.deepEqual(ids('### F1. A\na) one\nb) two\n'), ['F1 F1.a F1.b']);
  assert.deepEqual(ids('### F1. A\n(1) one\n(2) two\n'), ['F1 F1.1 F1.2']);
  assert.deepEqual(ids('### F1. A\nIt does (a) one, and (b) two.\n'), ['F1 F1.a F1.b']);
  assert.deepEqual(ids('- `TR-1` — it does 1) one and 2) two\n- `TR-2` — it does this:\n  1. one\n  2. two\n- `TR-3` — see (b)\n'), ['TR-1 TR-1.1 TR-1.2', 'TR-2 TR-2.1 TR-2.2', 'TR-3']);
  assert.deepEqual(ids(PLAN.replace('A player sorts a collection', '1. by name<br>2. by age')), ['FR-1', 'FR-2 FR-2.1 FR-2.2']);
  assert.deepEqual(ids('## F1. A\n### How\n1. one\n2. two\n## Later\n3. three\n'), ['F1 F1.1 F1.2']);
  // a part stands in for itself, or for the points it has
  assert.deepEqual(ids('### F1. A\n\n**F1a. First.**\n1. one\n2. two\n\n**F1b. Second.** Words.\n'), ['F1 F1a.1 F1a.2 F1b']);
});

test('trace: a part that has points says none of them; a part that has none is a point', () => {
  const w = world({ prd: '### F1. A\n\n**F1a. First.**\n1. one\n2. two\n\n**F1b. Second.** Words.\n', stories: { 'vault-01': story('vault-01', '[F1a, F1b]') }, items: [item('vault-01', ...DONE)] });
  prove(w, 'ex-vault-01');
  assert.deepEqual([req(w, 'vault/F1').answer, ...req(w, 'vault/F1').points.map((x) => x.answer)], ['in part', 'no story', 'no story', 'proven']);
});

test('trace: a list of points that is not followed keeps its requirement from proven', () => {
  for (const prd of ['### F1. A\n1. one\n2. two\n\nAnd:\n1. three\n', '### F1. A\ni. one\nii. two\n', '- `F1` — it does (i) one and (ii) two\n', '### F1. A\n\n**F1a. B.** (i) one, (ii) two\n']) {
    const w = world({ prd, stories: { 'vault-01': story('vault-01', prd.includes('three') ? '[F1.1, F1.2]' : '[F1]') }, items: [item('vault-01', ...DONE)] });
    prove(w, 'ex-vault-01');
    assert.equal(req(w, 'vault/F1').answer, 'in part', prd);
    assert.match(req(w, 'vault/F1').missing, /points under it \(line \d\) are not read/);
    assert.match(unread(w), /points under F1 that are not followed/);
    assert.match(run(w, 'requirements').out, /not proven while: points under it \(line \d\) are not read/);
  }
});

test('trace: a point the plan leaves out does not drop its requirement, and is told', () => {
  const w = world({ prd: `${POINTED}\n## Out of scope\n\n- F1.3: later\n` });
  assert.equal(answers(w).F1, 'nothing');
  assert.match(unread(w), /the plan leaves out one point/);
});

// ---------- one proof for several requirements ----------

test('trace: requirements that stand on the same pass rows say so, and others do not', () => {
  const prd = plan(['FR-2', 'Sort'], ['FR-3', 'Print'], ['FR-4', 'Lend']);
  const criteria = ['`FR-1`, `FR-2` — a player sees both.', '`FR-3` — a player prints.', 'A player lends.'];
  const w = world({ prd, stories: { 'vault-01': story('vault-01', '[FR-1, FR-2, FR-3, FR-4]', { criteria }) }, items: [item('vault-01', ...DONE)] });
  const shares = (k) => traced(w).initiatives[0].requirements.map((r) => (r[k] || []).join());
  assert.deepEqual([shares('sharesProof'), shares('sharesCriteria')], [['', '', '', ''], ['vault/FR-2', 'vault/FR-1', '', '']]);
  assert.match(run(w, 'requirements').out, /shares criteria not yet passed with FR-2\n/);
  prove(w, 'ex-vault-01');
  assert.deepEqual([shares('sharesProof'), shares('sharesCriteria')], [['vault/FR-2', 'vault/FR-1', '', ''], ['', '', '', '']]);
  assert.match(run(w, 'requirements').out, /FR-1 {2}proven .*\n.*\n {4}shares its proof with FR-2\n/);
});

test('trace: where no criterion carries an id they all share them; proof of another story is not shared', () => {
  const stories = { 'vault-01': story('vault-01', '[FR-1]'), 'vault-02': story('vault-02', '[FR-1, FR-2]') };
  const w = world({ stories, items: [item('vault-01', ...DONE), item('vault-02')] });
  prove(w, 'ex-vault-01');
  const r = req(w, 'vault/FR-1');
  assert.deepEqual([r.sharesProof, r.sharesCriteria], [undefined, ['vault/FR-2']]);
});

test('trace: an item with no story shares by its own criteria', () => {
  const init = { metadata: { initiative: 'vault', evidence_head: undefined } };
  const w = world({ items: [loose('ex-1', 'Done when: FR-1, FR-2 a player sees both.', init, 'merged')] });
  assert.deepEqual(req(w, 'vault/FR-1').sharesCriteria, ['vault/FR-2']);
});

// ---------- built, and no record of it ----------

test('trace: no record, where a story says it was done or shipped earlier, or an item names a pull request with no merge', () => {
  const said = (id, reason) => story('x', `[${id}]`, { status: 'superseded', more: '' }).replace('id: x', `id: vault-${id.slice(3)}`).replace('size: M', `size: M\nsuperseded_reason: ${reason}`);
  const stories = {
    'vault-1': story('vault-1', '[FR-1]', { status: 'done' }),
    'vault-2': said('FR-2', '"Shipped before the tracker existed: see the notes"'),
    'vault-3': said('FR-3', 'Not built as a story, shipped never'),
    'vault-4': story('vault-4', '[FR-4]'),
    'vault-5': said('FR-5', 'Another design'),
    'vault-6': story('vault-6', '[FR-6]'),
    'vault-7': story('vault-7', '[FR-7]', { status: 'done' }),
  };
  const pr = (id, more, status = 'open') => { const b = item(id); return { ...b, status, metadata: { ...b.metadata, ...more } }; };
  const items = [pr('vault-4', { merged_pr: '12' }), pr('vault-5', { merged_pr: '13' }), pr('vault-6', { pr: '14' }), pr('vault-7', {})];
  const w = world({ prd: plan(...[2, 3, 4, 5, 6, 7].map((n) => [`FR-${n}`, `Thing ${n}`])), stories, items });
  assert.deepEqual(answers(w), { 'FR-1': 'no record', 'FR-2': 'no record', 'FR-3': 'nothing', 'FR-4': 'no record', 'FR-5': 'no record', 'FR-6': 'started', 'FR-7': 'no record' });
  assert.equal(req(w, 'vault/FR-1').missing, 'no item carries story vault-1, which says it is done');
  assert.equal(req(w, 'vault/FR-2').missing, 'story vault-2 is superseded as shipped earlier');
  assert.match(req(w, 'vault/FR-4').missing, /item ex-vault-4 names pull request 12 and has no merge recorded/);
  assert.match(req(w, 'vault/FR-5').missing, /item ex-vault-5 of superseded story vault-5 names pull request 13/);
  assert.match(req(w, 'vault/FR-7').missing, /has no merge recorded, and story vault-7 says it is done/);
  w.mem.beads.get('ex-vault-6').status = 'closed';
  assert.equal(answers(w)['FR-6'], 'no record');
});

// ---------- the forms ----------

test('trace: the three forms a plan defines a requirement in, and nothing else', () => {
  const list = T.requirementsOf('# P\n\n- `TR-1` — starts again\n  by itself\n- `S-1` — a scenario\n\n```\n- `TR-8` — an example\n```\n\n## Assumptions\n\n- `TR-9` — not one\n');
  assert.deepEqual(list.reqs.map((r) => [r.id, r.line]), [['TR-1', 3]]);
  assert.deepEqual([list.unread.map((u) => [u.id, u.line]), list.others], [[['TR-9', 13]], { S: 1 }]);
  const heads = T.requirementsOf('### F1. Capture\n1. one\n2. two\n\n**F1a. A part.**\n\n### F12. Later\n\n### S-1: a scenario\n');
  assert.deepEqual(heads.reqs.map((r) => [r.id, r.text, r.points.length]), [['F1', 'Capture', 3], ['F12', 'Later', 0]]);
  assert.deepEqual([...heads.parts], [['F1a', 'F1']]);
  // a table of checks repeats the ids of the table of requirements, and so do the scenarios
  const both = T.requirementsOf(`${PLAN}\n| ID | Check |\n| :-- | :-- |\n| FR-1 | test |\n\n- \`FR-1\` — said again\n`);
assert.deepEqual([both.reqs.map((r) => r.id), both.reqs.some((r) => r.also)], [['FR-1', 'FR-2'], false]);
  assert.match(T.requirementsOf(PLAN.replace('FR-2', 'the second')).unread[0].why, /whose id is not read: "the second"/);
});

test('trace: spans of ids are written out', () => {
  const ids = (text) => [...T.idsIn(text)];
  assert.deepEqual(ids('`FR-1`–`FR-3`, FR-5..7 and FR-9/10, F2; not XFR or FR'), ['FR-1', 'FR-2', 'FR-3', 'FR-5', 'FR-6', 'FR-7', 'FR-9', 'FR-10', 'F2']);
  assert.deepEqual(ids('F13.1-3, FR-2.b, `F24a.2`. F3.\nF4.x9 F5.1–F5.2'), ['F13.1', 'F13.2', 'F13.3', 'FR-2.b', 'F24a.2', 'F3', 'F4', 'F5.1', 'F5.2']);
});

test('trace: every form a story names its requirements in', () => {
  const names = (text) => T.namedBy(text).field.map((f) => (f.init ? `${f.init}/${f.id}` : f.id));
  assert.deepEqual(names(story('a', '[FR-1, FR-2] # two of them')), ['FR-1', 'FR-2']);
  assert.deepEqual(names(story('a', '[FR-1–FR-3]')), ['FR-1', 'FR-2', 'FR-3']);
  assert.deepEqual(names(story('a', '[FR-1,\n  FR-2]')), ['FR-1', 'FR-2']);
  assert.deepEqual(names(story('a', '', { field: 'requirements:\n  - FR-1\n  - other/FR-2\n' })), ['FR-1', 'other/FR-2']);
  assert.deepEqual(names(story('a', '', { field: '', more: '\n**Requirements:** FR-1, FR-2\n' })), ['FR-1', 'FR-2']);
  const tags = T.namedBy(story('a', '[]', { criteria: ['`FR-1`/`FR-2` — a player sees it.', 'A player sees more. `FR-3`, `other/FR-8`', '`FR-4`\'s old form is seen, as in `FR-5`.', 'other/FR-6: a player sees.', 'FR-7 is not touched.'] })).criteria.map((c) => c.tags.map((t) => [t.init, t.id].filter(Boolean).join('/')));
  assert.deepEqual(tags, [['FR-1', 'FR-2'], ['FR-3', 'other/FR-8'], [], ['other/FR-6'], []]);
  assert.deepEqual(T.namedBy(story('a', '[ex-9, FR-1 and more, FR-4–FR-2]')).odd, ['ex-9', 'FR-1 and more', 'FR-4–FR-2']);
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
  const files = { '.delivery/initiatives/other/prd.md': PLAN, '.delivery/stories/x-1.md': story('x-1', '[FR-1, vault/FR-2]', { epic: 'Other' }), '.delivery/initiatives/bare/brief.md': '# B\n', '.delivery/initiatives/prose/prd.md': '# P\n\nIt must be quick.\n' };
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
  assert.match(r.out, /or whose numbers stand unmarked inside a sentence\n {2}- every wording of a denial/);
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

test('trace check: a story that puts an item\'s id or another label in requirements is named, and that alone refuses nothing', () => {
  const w = world({ stories: { 'vault-01': story('vault-01', '[9]'), 'vault-02': story('vault-02', '[bug-fix, FR-1]'), 'vault-03': story('vault-03', '[ZZ-4]'), 'vault-04': story('vault-04', '[FR-2]') }, items: [loose('ex-9', 'x', {})] });
  const r = run(w, 'check');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Stories whose requirements field names no requirement \(3\).*\n {2}\S*vault-01\.md: requirements: 9 \(no requirement id: the id of an item\)\n {2}\S*vault-02\.md: requirements: bug-fix \(no requirement id\)\n {2}\S*vault-03\.md: it names ZZ-4, /);
  assert.deepEqual(JSON.parse(run(w, 'check', '--json').out).labels.map((l) => l.file.split('/').pop()), ['vault-01.md', 'vault-02.md', 'vault-03.md']);
  assert.doesNotMatch(run(world({ stories: { 'vault-01': story('vault-01', '[FR-1]') } }), 'check').out, /names no requirement/);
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
  assert.match(first.out, new RegExp(`read at commit ${git('rev-parse', 'HEAD').slice(0, 12)}; plans and stories [0-9a-f]{12}, records [0-9a-f]{12}; 2 stories read from .delivery/stories`));
  assert.match(first.out, /Overall: 2 requirements: 2 merged\n/);
  fs.writeFileSync(list, JSON.stringify(w.mem.list().reverse()));
  assert.equal(ran('requirements').out, first.out);
  assert.equal(files(), before, 'the project is as it was, git\'s index included');
  fs.appendFileSync(path.join(w.root, '.delivery/stories/vault-01.md'), '\n');
  assert.match(ran('check').out, /with 1 plan and story files changed since/);
});

// ---------- never proven in a doubt ----------

const TWO = { criteria: ['`FR-1` — a player sees it.', '`FR-2` — a player sorts it.'] };
// a waiver comes before the deploy; `pass` are the criteria checked after it
function waive(w, id, waived, pass) {
  const say = (now, ...argv) => { const r = E.main(argv, { cwd: w.root, env: process.env, bd: w.bd, who: { root: w.root, team: w.team, roleId: 'delivery-lead', instance: 'delivery-lead', actor: 'dev@pc/delivery-lead', roleDir: null }, now, verifyRecord: owners }); assert.equal(r.code, 0, r.out); };
  for (const n of waived) say('2026-10-10T09:00:00Z', 'waive', id, '--criterion', String(n), '--record', 'dec-delivery-lead-000001', '--risk', 'small');
  const b = w.mem.beads.get(id);
  Object.assign(b, shipped({ ...b, metadata: { ...b.metadata, deployed_at: AT.deployed_at, deployed_sha: AT.deployed_sha } }, 'deployed', ...(pass.length ? [] : ['verified'])));
  for (const n of pass) say('2026-10-12T08:00:00Z', 'add', id, '--criterion', String(n), '--result', 'pass', '--surface', 'S1', '--sha', AT.deployed_sha, '--record', 'dec-delivery-lead-000001');
  b.status = 'closed';
}
const checked = (o) => { const w = world({ items: [item('vault-01', ...DONE)], ...o }); prove(w, 'ex-vault-01'); return w; };
const lines = (w) => run(w, 'requirements').out;

test('trace: a waived criterion proves nothing, and is no pass row', () => {
  const one = world({ stories: { 'vault-01': story('vault-01', '[FR-1, FR-2]', TWO) }, items: [item('vault-01', 'merged')] });
  waive(one, 'ex-vault-01', [1], [2]);
  assert.deepEqual(answers(one), { 'FR-1': 'live', 'FR-2': 'proven' });
  assert.deepEqual(req(one, 'vault/FR-1').pieces[0].proof, { rows: [], passed: 0, waived: 1, total: 1 });
  assert.match(req(one, 'vault/FR-1').missing, /criterion 1 of story vault-01 was waived, which is no pass/);
  // the same count for the whole item, as the product map writes it
  const whole = require('./lib/owner-map.js').proofOf(one.root, one.mem.show('ex-vault-01'), { team: one.team, verifyRecord: owners });
  assert.deepEqual([whole.passed, whole.waived, whole.total, whole.rows, whole.waivers], [1, 1, 2, [{ criterion: 2, id: 'ev-ex-vault-01-2' }], [1]]);
  const every = world({ stories: { 'vault-01': story('vault-01', '[FR-1, FR-2]', TWO) }, items: [item('vault-01', 'merged')] });
  waive(every, 'ex-vault-01', [1, 2], []);
  assert.deepEqual(answers(every), { 'FR-1': 'live', 'FR-2': 'live' });
  assert.match(req(every, 'vault/FR-1').missing, /every criterion was waived/);
  // no id on the criteria: they all stand for it, the waived one too
  const plain = world({ stories: { 'vault-01': story('vault-01', '[FR-1]', { criteria: ['A player sees it.', 'A player sorts it.'] }) }, items: [item('vault-01', 'merged')] });
  waive(plain, 'ex-vault-01', [1], [2]);
  assert.equal(req(plain, 'vault/FR-1').answer, 'live');
});

test('trace: where criteria carry ids, a requirement that none carries is not proven by the others', () => {
  const w = checked({ stories: { 'vault-01': story('vault-01', '[FR-1, FR-2]', { criteria: ['`FR-1` — a player sees it.', 'A player sorts it.'] }) } });
  assert.deepEqual(answers(w), { 'FR-1': 'proven', 'FR-2': 'live' });
  assert.deepEqual(req(w, 'vault/FR-1').pieces[0].proof.rows, ['ev-ex-vault-01-1']);
  assert.match(req(w, 'vault/FR-2').missing, /no criterion of story vault-01 carries FR-2, while others carry an id/);
});

test('trace: an item proves only the story its story_file names; a second story that points at it is refused', () => {
  const second = story('vault-02', '[FR-2]').replace('size: M', 'size: M\nbead: ex-vault-01');
  const w = checked({ stories: { 'vault-01': story('vault-01', '[FR-1]'), 'vault-02': second } });
  assert.deepEqual(answers(w), { 'FR-1': 'proven', 'FR-2': 'started' });
  assert.match(req(w, 'vault/FR-2').missing, /item ex-vault-01, which it names, carries story vault-01/);
  const r = run(w, 'check');
  assert.equal(r.code, 1);
  assert.match(r.out, /vault-02\.md names item ex-vault-01, which carries another story, \S*vault-01\.md/);
  // named by the story alone, or by its id alone: checked against the item's own words, not the story's criteria
  const alone = loose('ex-1', 'Done when: a player sees something.', {}, 'merged', 'deployed');
  for (const [text, metadata] of [[story('vault-01', '[FR-1]').replace('size: M', 'size: M\nbead: ex-1'), {}], [story('vault-01', '[FR-1]'), { story: 'Vault-01' }]]) {
    const v = world({ stories: { 'vault-01': text }, items: [{ ...alone, metadata: { ...alone.metadata, ...metadata } }] });
    prove(v, 'ex-1');
    assert.equal(req(v, 'vault/FR-1').pieces[0].item, 'ex-1');
    assert.equal(req(v, 'vault/FR-1').answer, 'live');
    assert.match(req(v, 'vault/FR-1').missing, /so it was not checked against the story's criteria/);
  }
});

test('trace: two stories with one file name or one id prove nothing, and check refuses them', () => {
  const files = { '.delivery/initiatives/vault/stories/vault-01.md': story('zz', '[FR-2]') };
  const w = checked({ stories: { 'vault-01': story('vault-01', '[FR-1]') }, files });
  assert.deepEqual(answers(w), { 'FR-1': 'live', 'FR-2': 'not read' });
  assert.match(req(w, 'vault/FR-1').missing, /2 stories have the file name vault-01\.md/);
  assert.match(unread(w), /initiatives\/vault\/stories\/vault-01\.md: it is not in \.delivery\/stories, where the gates read stories/);
  assert.equal(run(w, 'check').code, 1);
  const twin = checked({ stories: { 'vault-01': story('vault-01', '[FR-1]'), 'vault-02': story('Vault-01', '[FR-2]') } });
  assert.equal(req(twin, 'vault/FR-1').answer, 'live');
  assert.match(run(twin, 'check').out, /vault-01\.md and \S*vault-02\.md have the id vault-01/);
});

test('trace: a requirement of another initiative is only that one\'s, and a criterion\'s id is of its own', () => {
  const files = { '.delivery/initiatives/other/prd.md': PLAN };
  const w = checked({ stories: { 'vault-01': story('vault-01', '[other/FR-1]', { criteria: ['`FR-1` — a player sees it.'] }) }, files });
  assert.deepEqual([answers(w)['FR-1'], answers(w, 'other')['FR-1']], ['not read', 'live'], 'the criterion carries this initiative\'s FR-1, not the other\'s');
  assert.match(run(w, 'requirements').out, /no criterion of story vault-01 carries FR-1, while others carry an id/);
  assert.match(req(w, 'vault/FR-1').missing, /criterion 1 carries FR-1, and its requirements field does not name it/);
  const both = checked({ stories: { 'vault-01': story('vault-01', '[FR-1, other/FR-1]', { criteria: ['`other/FR-1` — a player sees it.'] }) }, files });
  assert.deepEqual([answers(both)['FR-1'], answers(both, 'other')['FR-1']], ['live', 'proven']);
});

test('trace: an id a criterion carries counts only where the field names it', () => {
  const w = checked({ stories: { 'vault-01': story('vault-01', '[FR-1]', { criteria: ['`FR-1` — a player sees it.', '`FR-2` — a player sorts it.'] }) } });
  assert.deepEqual(answers(w), { 'FR-1': 'proven', 'FR-2': 'not read' });
  // and it keeps another story from proving it alone
  const two = checked({ stories: { 'vault-01': story('vault-01', '[FR-2]'), 'vault-02': story('vault-02', '[FR-1]', { criteria: ['`FR-2` — a player sorts it.'] }) }, items: [item('vault-01', ...DONE), item('vault-02')] });
  assert.equal(req(two, 'vault/FR-2').answer, 'in part');
});

test('trace: a "Requirements:" line counts only in the story\'s own body, and never beside the field', () => {
  const said = (more, over = { field: '' }) => req(checked({ stories: { 'vault-01': story('vault-01', '[]', { more, ...over }) } }), 'vault/FR-1').answer;
  assert.equal(said('\nRequirements: FR-1\n'), 'live', 'read, and not covered by the scope that was agreed');
  for (const more of ['\n```\nRequirements: FR-1\n```\n', '\n> Requirements: FR-1\n', '\n<!--\nRequirements: FR-1\n-->\n', '\n## Out of scope\n\nRequirements: FR-1\n']) assert.equal(said(more), 'nothing', more);
  assert.equal(said('\nRequirements: FR-1\n', {}), 'nothing', 'the field is there, and empty');
  assert.equal(said('\nRequirements: FR-1\n', { field: 'requirements:\n' }), 'nothing');
});

test('trace: whatever is numbered or lettered under a requirement and not followed keeps it from proven', () => {
  const again = (text) => reqs(text).reqs[0].again || null;
  for (const [body, line] of [['**1.** one\n**2.** two', 2], ['**1. one**\n**2. two**', 2], ['#### 1. one\n#### 2. two', 2], ['A. one\nB. two', 2], ['I. one\nII. two', 2], ['It does (A) one and (B) two.', 1],
    ['1. one\n2. two\n\nAlso:\na) three\nb) four', 6], ['1. one\n   1. sub\n2. two', 3], ['1. one\n   2. sub', 3], ['1. one: (a) x and (b) y\n2. two', 2], ['It does (a) x and (b) y.\n1. one\n2. two', 1], ['1. one\n2. two\n10) ten', 4], ['3. three\n4. four', 2],
    ['> 1. one\n> 2. two', 2], ['~~~\n1. one\n2. two\n~~~', 3], ['| # | what |\n|--|--|\n| 1 | a |', 4], ['**F1a. First.**\n1. one\n1. two', 4]]) assert.equal(again(`### F1. A\n${body}\n`), line, body);
  assert.equal(again('- F1: this:\n1. one\n2. two\n'), 2, 'numbered lines after a list line, not indented under it');
  assert.equal(again('- F1: a\n- F1.1: one\n'), 2);
  assert.equal(reqs('| ID | Requirement | Note |\n|--|--|--|\n| FR-1 | one | (a) x, (b) y |\n').reqs[0].again, 3);
  assert.equal(again('### F1. A\n1. one\n2. two\n\nFailure path: none.\n- a note\n'), null);
  const both = reqs('| ID | Requirement |\n|--|--|\n| FR-1 | (a) x (b) y |\n\n### FR-1. A\n1. one\n2. two\n3. three\n').reqs[0];
  assert.equal(both.again, 5, 'two lists of its points that are not the same');
});

test('trace: anything else that names a requirement and is unfinished, cut or not read keeps it from proven, and is shown', () => {
  const base = { 'vault-01': story('vault-01', '[FR-1]') };
  const say = (o, why) => { const w = checked(o); assert.equal(req(w, 'vault/FR-1').answer, 'in part', String(why)); assert.match(lines(w), why); assert.match(req(w, 'vault/FR-1').missing, new RegExp(why.source.replace('not proven while: .*', ''))); };
  const items = (...more) => [item('vault-01', ...DONE), ...more];
  const init = { metadata: { initiative: 'vault', evidence_head: undefined } };
  say({ stories: { ...base, 'vault-02': story('vault-02', '[FR-1 second half]') }, items: items(item('vault-02')) }, /not proven while: .*vault-02\.md \(its requirements field writes FR-1 second half\)/);
  say({ stories: { ...base, 'vault-02': story('vault-02', '[FR-1]').replace('id: vault-02\n', '') }, items: items(item('vault-02')) }, /not proven while: .*vault-02\.md \(a story with no id/);
  say({ stories: { ...base, 'vault-02': story('vault-02', '[FR-1]') }, items: items(item('vault-02', 'cut')) }, /not proven while: .*item ex-vault-02 of story vault-02 is cut/);
  say({ stories: { ...base, 'vault-02': story('vault-02', '[FR-1]', { status: 'Dropped' }) }, items: items() }, /not proven while: .*story vault-02 is dropped/);
  say({ stories: { ...base, 'vault-02': story('vault-02', '[FR-1]', { status: 'Superseded' }) }, items: items() }, /not proven while: .*story vault-02 names it and is superseded, with no story in its place/);
  say({ stories: base, items: items(loose('ex-b', 'It broke. Done when: the player sees FR-1 again.', init)) }, /not proven while: .*named by item ex-b/);
  say({ stories: base, items: items(loose('ex-b', 'It broke.', { ...init, title: 'FR-1 is broken' })) }, /not proven while: .*named by item ex-b/);
  say({ stories: { ...base, 'zz-1': story('zz-1', '[FR-1]', { epic: 'none' }) }, items: items() }, /not proven while: .*zz-1\.md, which does not say whose requirement it is/);
  // one that is replaced by a story that names it is no doubt, and neither is one named in passing
  const fine = checked({ stories: { 'vault-01': story('vault-01', '[FR-1]'), 'vault-02': story('vault-02', '[FR-1]', { status: 'superseded' }).replace('size: M', 'size: M\nsuperseded_by: [vault-01]'), 'vault-03': story('vault-03', '[]', { status: 'done', more: '\nAfter FR-1.\n' }) }, items: items() });
  assert.equal(req(fine, 'vault/FR-1').answer, 'proven');
});

test('trace: a requirement is in part while one that is by its id a part of it is not proven', () => {
  const w = checked({ prd: '### F1. A\n\n### F1b. B\n\n### F2. C\n', stories: { 'vault-01': story('vault-01', '[F1, F2]') } });
  assert.deepEqual(answers(w), { F1: 'in part', F1b: 'nothing', F2: 'proven' });
  assert.match(lines(w), /not proven while: F1b, by its id a part of it, is "nothing"/);
});

test('trace: an item opened again after its check, or changed later and not deployed, is not proven', () => {
  const w = checked({ stories: { 'vault-01': story('vault-01', '[FR-1]') } });
  const b = w.mem.beads.get('ex-vault-01');
  assert.equal(req(w, 'vault/FR-1').answer, 'proven');
  b.status = 'open';
  assert.equal(req(w, 'vault/FR-1').answer, 'live');
  assert.match(lines(w), /item ex-vault-01 is checked and is not closed: it is not finished, or was opened again after its check/);
  b.status = 'Closed';
  assert.equal(req(w, 'vault/FR-1').answer, 'proven');
  b.metadata.merged_at = '2026-10-13T08:00:00Z';
  assert.equal(req(w, 'vault/FR-1').answer, 'live');
  assert.match(lines(w), /a later change of item ex-vault-01 is merged and not deployed/);
  delete b.metadata.merged_at;
  assert.match(req(w, 'vault/FR-1').missing, /when it was merged and deployed is not recorded/);
});

test('trace: an item that is only the check of another is no work of its own', () => {
  const check = { ...item('vault-01'), id: 'ex-rc', title: 'Check FR-1' };
  check.metadata.reality_check_for = 'ex-vault-01';
  const w = checked({ stories: { 'vault-01': story('vault-01', '[FR-1]') }, items: [item('vault-01', ...DONE), check] });
  assert.deepEqual([req(w, 'vault/FR-1').answer, req(w, 'vault/FR-1').pieces.length], ['in part', 1], 'the check is still open');
  w.mem.beads.get('ex-rc').status = 'closed';
  assert.deepEqual([req(w, 'vault/FR-1').answer, req(w, 'vault/FR-1').pieces.length], ['proven', 1]);
});

test('trace: what leaves a story or an item without a requirement is told', () => {
  const w = world({ stories: { 'zz-1': story('zz-1', '[FR-1]', { epic: 'none' }), 'vault-02': story('vault-02', '[FR-1]').replace('id: vault-02\n', '') }, items: [item('gone')] });
  assert.match(unread(w), /zz-1\.md: its epic names no initiative/);
  assert.match(unread(w), /vault-02\.md: a story with no id in its frontmatter/);
  assert.match(unread(w), /item ex-gone: it names the story file gone\.md, which is not in \.delivery\/stories/);
  assert.deepEqual(answers(w), { 'FR-1': 'not read', 'FR-2': 'nothing' });
});

test('trace: an id in another spelling is told as not read, and keeps the requirement from proven', () => {
  const w = checked({ stories: { 'vault-01': story('vault-01', '[FR-1]'), 'vault-02': story('vault-02', '[fr-1]'), 'vault-03': story('vault-03', '[FR-02]'), 'vault-04': story('vault-04', '[FR‑2]') }, items: [item('vault-01', ...DONE)] });
  assert.deepEqual(answers(w), { 'FR-1': 'in part', 'FR-2': 'not read' });
  const r = run(w, 'check');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /vault-02\.md: requirements: fr-1 \(no requirement id\)/);
  assert.match(r.out, /vault-03\.md: it names FR-02, which is not read: the plan writes FR-2/);
  assert.match(req(w, 'vault/FR-2').missing, /vault-04\.md \(its requirements field writes FR‑2\)/);
});

// ---------- nothing of a plan vanishes ----------

test('trace: the forms requirements are written in', () => {
  const ids = (text) => { const r = reqs(text); return [r.reqs.map((x) => x.id).join(' '), r.unread.map((x) => `${x.id}:${x.line}`).join(' ')]; };
  for (const text of ['- **FR-1:** a\n- **FR-2** b\n', '1. FR-1: a\n2. FR-2: b\n', '- [ ] FR-1: a\n- [x] `FR-2` — b\n', '- FR-1 (must): a\n+ FR-2: b\n', '### FR-1 Import\n### FR-2 - Sort\n', '### `FR-1` A\n### 2. FR-2: B\n', '### FR-1) A\n### FR-2 — B\n',
    '| Priority | ID | Requirement |\n|--|--|--|\n| must | FR-1 | x |\n| must | FR-2 | y |\n', '| ID | Requirement |\n|--|--|\n| FR-1 | x |\n\n| FR-2 | y |\n',
    '- FR-1: a <!-- note\n- FR-9: hidden\n-->\n- FR-2: b\n', '<!-- a -->\n- FR-1: `<!--` a\n- FR-2: b `-->`\n', '````md\n```\n````\n- FR-1: a\n- FR-2: b\n', '~~~\n- FR-3: an example\n~~~\n- FR-1: a\n- FR-2: b\n', '**Out of scope:** none\n\n- FR-1: a\n- FR-2: b\n']) assert.deepEqual(ids(text), ['FR-1 FR-2', ''], text);
  // a table that says of each defect which requirement it is about defines none
  assert.deepEqual(ids('| # | Defect | Requirement |\n|--|--|--|\n| D-1 | x | FR-1, FR-2 |\n'), ['', 'FR-1:3 FR-2:3']);
  // another spelling of the id is read as the plan's own
  assert.deepEqual(ids('- TR-1: a\n- tr 2: b\n'), ['TR-1 TR-2', '']);
  for (const id of ['fr-1', 'Fr-1', 'FR\u20111', 'FR–1', 'FR 1', 'FR_1', 'FR.1', 'FR1']) assert.deepEqual([ids(`- ${id}: a\n`)[0], ids(`### ${id}. a\n`)[0], ids(`| ID | Requirement |\n|--|--|\n| ${id} | a |\n`)[0]], ['FR-1', 'FR-1', 'FR-1'], id);
});

test('trace: a line that begins with an id and is not read is told once, and is not in the totals', () => {
  const at = (text) => reqs(text).unread.map((x) => `${x.id}:${x.line}`).join(' ');
  for (const [text, want] of [['| Id | What |\n|--|--|\n| FR-2 | y |\n', 'FR-2:3'], ['## Spike results\n- FR-1: a\n', 'FR-1:2'], ['### R1. a\n- FR1: b\n- LONGER-1: c\n', 'R1:1 LONGER-1:3'], ['- FR-1 imports a file\n', 'FR-1:1'], ['FR-1: a paragraph\n', 'FR-1:1'], ['FR 1 imports\n', 'FR 1:1'],
    ['## Out of scope\n\n### Later\n- FR-1: a\n### FR-2. B\n', 'FR-1:4 FR-2:5'], ['| ID | Requirement |\n|--|--|\n| the first | x |\n', 'the first:3'], ['- FR-1: a\n```\n- FR-2: b\n', 'null:2']]) assert.equal(at(text), want, text);
  const w = world({ prd: `${PLAN}\n## Later\n\n- FR-7 prints a list\n`, stories: { 'vault-01': story('vault-01', '[FR-7]') }, files: { '.delivery/initiatives/vault/prd/part2.md': '- FR-9: z\n' } });
  assert.deepEqual(answers(w), { 'FR-1': 'nothing', 'FR-2': 'nothing' });
  assert.match(lines(w), /Overall: 2 requirements: 2 nothing\n/);
  assert.match(unread(w), /prd\.md:16: a line begins with an id, and is in no form a requirement is read in/);
  assert.match(unread(w), /prd\/part2\.md: a plan file that is not read/);
  const c = run(w, 'check');
  assert.equal(c.code, 0, 'the story names what the plan does write');
  assert.match(c.out, /vault-01\.md: it names FR-7, which \S*prd\.md:16 writes in a form that is not read/);
});

test('trace: only the whole title of a section drops, and an id defined twice shows both', () => {
  const w = world({ prd: PLAN.replace('## Out of scope', '## Dropped connections\n\n- FR-1: reconnects.\n\n## Out of scope') });
  assert.equal(answers(w)['FR-1'], 'nothing');
  const twice = checked({ prd: PLAN.replace('| FR-2 | A player sorts a collection', '| FR-1 | Something quite else'), stories: { 'vault-01': story('vault-01', '[FR-1]') } });
  assert.equal(req(twice, 'vault/FR-1').answer, 'in part');
  assert.match(lines(twice), /FR-1 {2}in part {2}A player imports a collection .*\n.*\n {4}also defined as: Something quite else {2}\[prd\.md:8\]\n {4}not proven while: it is defined 2 times/);
});

test('trace: a heading of the plan that says delivered, with no story, is no record', () => {
  const w = world({ prd: '### F1. Capture — delivered\n\n### F2. Parcels delivered on time\n\n### F3. Sort — delivered (on test data)\n\n### F4. Print - shipped (on test data)\n\n### F5. Lend — delivered, one screen left\n', stories: { 'vault-01': story('vault-01', '[F3]') } });
  assert.deepEqual(answers(w), { F1: 'no record', F2: 'nothing', F3: 'started', F4: 'no record', F5: 'no record' });
  // the word inside a heading is no mark
  const inside = ['Orders: shipped parcels', 'Mail — delivered late', 'Files (released monthly)', 'Lend — not delivered', 'Scan - shipped then recalled', 'Pay, delivered, in part'];
  assert.deepEqual([...new Set(Object.values(answers(world({ prd: inside.map((x, i) => `### F${i + 1}. ${x}\n`).join('\n') }))))], ['nothing']);
  assert.match(req(w, 'vault/F1').missing, /the plan's heading says it is delivered/);
});

// ---------- the same heads, the same answers ----------

test('trace: whatever changes an answer changes one of the digests', () => {
  const heads = (w) => { const t = traced(w); return [t.texts, t.records]; };
  const w = checked({ stories: { 'vault-01': story('vault-01', '[FR-1]') }, files: { '.delivery/initiatives/other/prd.md': PLAN } });
  const first = heads(w);
  assert.deepEqual(heads(w), first);
  const changes = (what, i, act, undo) => { act(); assert.notEqual(heads(w)[i], first[i], what); assert.equal(heads(w)[1 - i], first[1 - i], what); undo(); assert.deepEqual(heads(w), first, what); };
  const file = (what, i, rel, change) => { const f = path.join(w.root, rel); const was = fs.readFileSync(f, 'utf8'); changes(what, i, () => fs.writeFileSync(f, change(was)), () => fs.writeFileSync(f, was)); };
  file('a story', 0, '.delivery/stories/vault-01.md', (t) => `${t}\n`);
  file('a plan', 0, '.delivery/initiatives/vault/prd.md', (t) => `${t}\n`);
  file('the surface', 1, '.delivery/initiatives/vault/surface.json', (t) => t.replace('plain chat', 'another mode'));
  const b = w.mem.beads.get('ex-vault-01');
  const parent = b.parent;
  changes('the parent of an item', 1, () => { b.parent = 'ex-other'; }, () => { b.parent = parent; });
  // the owner's record behind the pass row no longer verifies
  const gone = JSON.parse(cli.main(['requirements', '--json'], { bd: w.bd, who: { root: w.root, team: w.team }, verifyRecord: () => ({ ok: false, error: 'not found' }) }).out);
  assert.equal(gone.initiatives.find((i) => i.name === 'vault').requirements[0].answer, 'live');
  assert.notEqual(gone.records, first[1]);
});

test('trace: what is wrong with the file given as items is said without its words', () => {
  const w = world();
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'trace-items-')), 'x.json');
  for (const text of ['token=abcd1234\n', '{"token": "abcd1234"}', '["abcd1234"]']) {
    fs.writeFileSync(f, text);
    const r = cli.main(['check', '--project', w.root, '--items', f], { env: {} });
    assert.equal(r.code, 2);
    assert.match(r.out, /is not a list of items/);
    assert.doesNotMatch(r.out, /abcd|token/);
  }
  assert.match(cli.main(['check', '--project', w.root, '--items', `${f}.none`], { env: {} }).out, /cannot be read \(ENOENT\)/);
});

// ---------- proven only when nothing is in doubt ----------

test('trace: a requirement is proven only where the agreed scope covers the field that names it', () => {
  const fields = { list: 'requirements:\n  - FR-1\n', bracket: 'requirements: [FR-1,\n  FR-2]\n', capital: 'Requirements: [FR-1]\n', spaced: '  requirements : [FR-1]\n' };
  for (const [what, field] of Object.entries(fields)) {
    const w = checked({ stories: { 'vault-01': story('vault-01', '', { field }) } });
    assert.equal(answers(w)['FR-1'], 'live', what);
    assert.match(req(w, 'vault/FR-1').missing, /story vault-01 names it in a form that its agreed scope does not cover/, what);
    const c = run(w, 'check');
    assert.equal(c.code, 1, what);
    assert.match(c.out, /vault-01\.md names FR-1.* in a form that the story's agreed scope does not cover, .*: write one line, requirements: \[FR-1/, what);
  }
  const line = checked({ stories: { 'vault-01': story('vault-01', '["FR-1"] # the first') } });
  assert.deepEqual([answers(line)['FR-1'], run(line, 'check').code], ['proven', 0]);
});

test('trace: what a story came to name after it was made ready is not proven, nor is a story with no record of that', () => {
  const w = checked({ stories: { 'vault-01': story('vault-01', '[FR-1]') } });
  put(w.root, '.delivery/stories/vault-01.md', story('vault-01', '[FR-1, FR-2]'));
  assert.deepEqual(answers(w), { 'FR-1': 'live', 'FR-2': 'live' });
  put(w.root, '.delivery/stories/vault-01.md', story('vault-01', '[FR-1]'));
  assert.equal(answers(w)['FR-1'], 'proven');
  delete w.mem.beads.get('ex-vault-01').metadata.ready_hash;
  assert.equal(answers(w)['FR-1'], 'live');
  assert.match(req(w, 'vault/FR-1').missing, /ex-vault-01 has no record of the scope it was made ready with/);
});

test('trace: a criterion that carries ids proves those alone', () => {
  const files = { '.delivery/initiatives/other/prd.md': PLAN };
  const said = (criteria, field = '[FR-1]') => answers(checked({ stories: { 'vault-01': story('vault-01', field, { criteria }) }, files }))['FR-1'];
  for (const c of ['`FR-2` — a player sorts.', 'FR-9: a player sorts.', '`other/FR-1` — a player sorts.', 'fr-2: a player sorts.', 'A player sorts. `FR-2, FR-9`', 'A player sorts. `FR-2 failure path`', '(FR-2) A player sorts.', 'A player sorts, as fr-2 asks.']) assert.equal(said([c]), 'live', c);
  for (const c of ['A player sorts.', 'UTF-8 names are kept.', 'S-1: a player sorts.', 'fr-1: a player sorts.', 'A player sorts. `FR-2, FR-1`', 'A player sorts. `FR-1 failure path`', 'As FR-1 and FR-2 ask.', 'FR-2 is not touched.']) assert.equal(said([c]), 'proven', c);
  assert.equal(said(['A player sorts.', 'As FR-2 asks.']), 'proven', 'the first one is about no other');
  assert.deepEqual(['(F1.2) Two is seen.', '(F1.1) One is seen.'].map((c) => req(checked({ prd: POINTED, stories: { 'vault-01': story('vault-01', '[F1.1]', { criteria: [c] }) } }), 'vault/F1').points[0].answer), ['live', 'proven']);
  // a point in another spelling is the requirement, and that point only where the story names it
  const w = (field) => req(checked({ prd: '### F1. A\n1. one\n', stories: { 'vault-01': story('vault-01', field, { criteria: ['One. `F1-1`'] }) } }), 'vault/F1');
  assert.deepEqual([w('[F1]').pieces[0].points, w('[F1.1]').pieces[0].points, w('[F1.1]').answer], [[], ['F1.1'], 'proven']);
});

test('trace: a mention is always on the requirement\'s lines, and one that is open or cut keeps it from proven', () => {
  const init = { metadata: { initiative: 'vault', evidence_head: undefined } };
  const base = { 'vault-01': story('vault-01', '[FR-1]') };
  const own = item('vault-01', ...DONE);
  const said = (o) => { const w = checked(o); return [req(w, 'vault/FR-1').answer, lines(w)]; };
  const doubt = (o, why) => { const [answer, out] = said(o); assert.equal(answer, 'in part', String(why)); assert.match(out, why); assert.match(out, /written in passing, not named, in /); };
  const words = (over, ...states) => loose('ex-b', 'The second half of FR-1.', { ...init, title: 'More', ...over }, ...states);
  doubt({ stories: base, items: [own, words({})] }, /not proven while: its id stands in the text of item ex-b, which is open/);
  doubt({ stories: base, items: [own, words({ status: 'closed' }, 'cut')] }, /not proven while: its id stands in the text of item ex-b, which is cut/);
  doubt({ stories: base, items: [own, { ...words({}), description: 'x', acceptance_criteria: 'as fr_1 asks' }] }, /item ex-b, which is open/);
  doubt({ stories: base, items: [own, loose('ex-b', 'After vault/FR-1.', { metadata: { initiative: 'other', evidence_head: undefined } })], files: { '.delivery/initiatives/other/prd.md': PLAN } }, /item ex-b, which is open/);
  const second = (over) => ({ ...base, 'vault-02': story('vault-02', '[FR-2]', { criteria: ['The rest of FR-1 is seen.'], ...over }) });
  doubt({ stories: second({}), items: [own, item('vault-02')] }, /not proven while: its id stands in the text of \S*vault-02\.md, which is not finished/);
  doubt({ stories: second({ status: 'done' }), items: [own, item('vault-02')] }, /vault-02\.md, which is not finished/);
  doubt({ stories: second({ status: 'cut' }), items: [own] }, /vault-02\.md, which is cut/);
  // finished work that only mentions it is shown, and is no doubt
  for (const o of [{ stories: base, items: [own, words({ status: 'closed' })] }, { stories: second({ status: 'done' }), items: [own] }, { stories: second({}), items: [own, { ...item('vault-02'), status: 'closed' }] }]) {
    const [answer, out] = said(o);
    assert.equal(answer, 'proven');
    assert.match(out, /written in passing, not named, in (?:item ex-b|vault-02\.md)/);
  }
  // an item that is cut, or is only a check, is no work for what its own criteria begin with
  for (const [over, ...states] of [[{ status: 'closed' }, 'cut'], [{ metadata: { ...init.metadata, reality_check_for: 'ex-vault-01' } }]]) {
    const w = checked({ stories: base, items: [own, { ...loose('ex-b', 'Done when: FR-1 a player sees it.', { ...init, ...over }, ...states) }] });
    assert.deepEqual([req(w, 'vault/FR-1').answer, req(w, 'vault/FR-1').pieces.length], ['in part', 1]);
  }
  // an open item of no initiative, where two plans have the id
  const none = loose('ex-n', 'After FR-1.', {}); delete none.metadata.roadmap_ref;
  assert.equal(said({ stories: base, items: [own, none], files: { '.delivery/initiatives/other/prd.md': PLAN } })[0], 'in part');
  assert.equal(said({ stories: base, items: [own, { ...none, status: 'closed' }], files: { '.delivery/initiatives/other/prd.md': PLAN } })[0], 'proven');
});

test('trace: any line under a requirement that begins with something that counts, in whatever dress, is a doubt', () => {
  const again = (text, id = 'F1') => reqs(text).reqs.find((r) => r.id === id).again || null;
  const dressed = ['7 is seen', '7: a', '7 – a', '- 7/ a', '7\\. a', '#7 a', '[7] a', '**(7)** a', '⑦ a', '7️⃣ a', '（7） a', 'c: a', '- c - a', '- [ ] c. a', '(iv) a', 'α) a', '- A-7: a', 'Step 7 a', 'Step c a', '- KR7: a', '- Case 7. a', '7.2 a', '- F1.7: a', 'F1.7 a', '- F1-c: a', 'F1c: a', '| 7.1 | a |\n|--|--|', '| Case | b |\n|--|--|\n| c | a |', '<ol><li>a</li></ol>', 'some words<br>7 b', 'F1 — c) a', '#### 7 a', '```\n7. a\n```'];
  for (const x of dressed) assert.ok(again(`### F1. A\nWords.\n\n${x}\n`), x);
  for (const x of ['a word', 'e.g. this', 'i.e. that', '- plain', 'T-shirts', 'Up to 7 of them', '## Next\n7. a']) assert.equal(again(`### F1. A\nWords.\n\n${x}\n`), null, x);
  // two marks in a row inside one text
  for (const x of ['it has b/ one, c/ two', 'it has (1a) one and (1b) two', 'one, (ii) two, (iii) three', 'one [2] two [3]', '1) one 2) two', 'one 1️⃣ two 2️⃣ three']) assert.ok(again(`### F1. A\n${x}\n`), x);
  assert.equal(again('### F1. A\nSee (b) and page 3. Then 7) and (x).\n'), null);
  // beside it, after it, in the row below it
  assert.equal(again('### F1. A\n### Criteria\n1. one\n'), 3);
  assert.equal(again('### F1. A\n1. one\n### Criteria\n2. two\n'), 4);
  assert.equal(again('### F1. A\n### Open questions\n1. one\n'), null);
  const table = (rest) => again(`## R\n| ID | Requirement |\n|--|--|\n| FR-1 | a |\n${rest}`, 'FR-1');
  assert.equal(table('| | and b |\n'), 5);
  assert.equal(table('\n1. one\n'), 6);
  assert.equal(table('\n### Points\nText.\n- a) one\n'), 8);
  assert.equal(table('\n## Next\n1. one\n'), null);
  assert.equal(again('- F1: a\n\nText:\n\n1. one\n'), 5);
  assert.equal(again('# P\n- F1: a\n#### Points\n1. one\n'), 4);
  assert.equal(again('# P\n- F1: a\n### Open questions\n1. one\n'), null);
  assert.equal(again('- F1: a\n- F2: b\n\n1. one\n'), null, 'they stand under the last one');
  assert.equal(again('| ID | Requirement |\n|--|--|\n| F1 | a;<br>- 1: b |\n'), 3);
  assert.equal(again('| ID | Requirement | Note |\n|--|--|--|\n| F1 | a | 1. b |\n'), 3);
  assert.equal(again('| ID | Requirement | Note |\n|--|--|--|\n| F1 | a | it has (a) x and (b) y |\n'), 3);
  // points in a second text of it that is in no form that is read
  assert.equal(again('- F1: a\n\n## More\n### About F1\n1. one\n'), 5);
  assert.equal(again('# P\n- F1: a\n\n# More\n(F1): it has (a) x and (b) y\n'), 5);
  assert.equal(again('- F1: a\n\nPrint as F1.7 says.\n'), 3);
  const w = checked({ prd: '### F1. A\nStep 1: one\n', stories: { 'vault-01': story('vault-01', '[F1]') } });
  assert.deepEqual([answers(w).F1, req(w, 'vault/F1').missing], ['in part', 'points under it (line 2) are not read']);
});

test('trace: a merge or deploy time with no zone is not recorded', () => {
  const w = checked({ stories: { 'vault-01': story('vault-01', '[FR-1]') } });
  const m = w.mem.beads.get('ex-vault-01').metadata;
  for (const [at, want] of [['2026-10-10T08:00:00', 'live'], ['2026-10-10', 'live'], ['2026-10-10T08:00:00Z', 'proven'], ['2026-10-10T08:00:00.5+02:00', 'proven']]) { m.merged_at = at; assert.equal(req(w, 'vault/FR-1').answer, want, at); }
  m.merged_at = '2026-10-10T08:00:00';
  assert.match(req(w, 'vault/FR-1').missing, /not recorded with a time and its zone/);
});

// ---------- the net ----------

test('trace: an id of a prefix the plan uses, however and wherever it is written, is told once', () => {
  const told = (text, o) => { const r = T.requirementsOf(`- FR-1: a\n- F1: b\n\n${text}\n`, o); assert.equal(r.reqs.length, 2, text); return r.unread.map((u) => `${u.id}:${u.line}`).join(' '); };
  for (const [text, want] of [['See FR-7, FR‑8 and (fr_9).', 'FR-7:4 FR-8:4 fr_9:4'], ['**FR-7** Print', 'FR-7:4'], ['> ### FR 7. Print', 'FR 7:4'], ['- [FR-7](#x) print', 'FR-7:4'], ['### FR-2–FR-4. All', 'FR-2:4 FR-3:4 FR-4:4'], ['- FR-7/8: both', 'FR-7:4 FR-8:4'], ['| must | FR-7 | x |', 'FR-7:4'], ['ID | What\n--- | ---\nFR-7 | x', 'FR-7:6'],
    ['See FR-7.\n\nAnd FR-7, FR 07.', 'FR-7:4'], ['Print as F1.7 says', 'F1.7:4'], ['### Feature F7: print', 'F7:4'], ['<b>FR</b>-7 prints', 'FR-7:4'], ['FR&#8209;7 prints', 'FR-7:4'], ['ＦＲ-7 prints', 'FR-7:4'], ['### NFR-2 & NFR-3', 'NFR-2:4 NFR-3:4'], ['## Out of scope\n\nFR-7 for shops', 'FR-7:6'],
    // no id of this plan's, or one it lists
    ['As FR-1, fr 1 and F-1 say', ''], ['if 7 or off 7', ''], ['XFR-7, MP4, UTF-8', ''], ['page f 7 of it', ''], ['- REQ-IMP-001: x', 'REQ-IMP-001:4'], ['`x`\n```\nFR-7\n```\n<!-- FR-8 -->', ''], ['As S-7 and OQ-3', '']]) assert.equal(told(text), want, text);
  assert.equal(told('As other/FR-7 and FR-8', { names: ['other'] }), 'FR-8:4');
  const w = world({ prd: PLAN.replace('# PRD: vault', '# PRD: vault, as FR-8 and FR-10 to FR-12 say') });
  assert.equal(traced(w).totals.all, 2);
  assert.match(lines(w), /Not read \(\d+\):\n(?:.*\n)* {2}\S*vault\/prd\.md:1: an id that is no requirement this plan lists, and no point of one that is followed \[FR-8, FR-10, FR-11, FR-12\]/);
});

test('trace: a second text of an id is shown, and the same text is not', () => {
  const w = checked({ prd: `${PLAN}\n## More\n\n- FR-1: Cards are priced in euros.\n- FR-2: A player *sorts* a collection.\n\n(FR-1): Prices are daily.\n`, stories: { 'vault-01': story('vault-01', '[FR-1]') } });
  assert.deepEqual([req(w, 'vault/FR-1').second.map((x) => x.text), req(w, 'vault/FR-2').second], [['Cards are priced in euros.', 'Prices are daily.'], undefined]);
  assert.match(lines(w), /also written as: Cards are priced in euros\. {2}\[prd\.md:16\]\n/);
  assert.equal(req(w, 'vault/FR-1').answer, 'proven');
  const zeros = reqs('- FR-1: a\n### FR-01. b\n1. one\n2. two\n').reqs;
  assert.deepEqual([zeros.length, zeros[0].points.length], [1, 2], 'one requirement, in two spellings');
});

test('trace: a link that leads nowhere is told and skipped', () => {
  const w = world({ stories: { 'vault-01': story('vault-01', '[FR-1]') } });
  fs.symlinkSync('/nowhere/x.md', path.join(w.root, '.delivery/stories/x.md'));
  fs.symlinkSync('/nowhere/y', path.join(w.root, '.delivery/initiatives/gone'));
  assert.equal(answers(w)['FR-1'], 'started');
  assert.match(unread(w), /initiatives\/gone: a link that leads nowhere, so it is not read\n(?:.*\n)*.*stories\/x\.md: a link that leads nowhere/);
});

// ---------- points named after the fact ----------

const covering = (covers, { requirements = '[F1]', criteria = ['One is seen.', 'Two is seen.', 'Three is seen.'], ...over } = {}) => story('vault-01', '', { field: `requirements: ${requirements}\n${covers}\n`, criteria, ...over });

test('trace: covers names the criteria of each point of a story that is already checked', () => {
  const w = checked({ prd: POINTED, stories: { 'vault-01': covering('phase_note: x') } });
  assert.equal(answers(w).F1, 'in part');
  // added after the check: the agreed scope is as it was
  put(w.root, '.delivery/stories/vault-01.md', covering('covers: [F1.1=1, F1.2=2, F1.3=2+3]'));
  const r = req(w, 'vault/F1');
  assert.equal(r.answer, 'proven');
  assert.deepEqual(r.pieces[0].covers, ['F1.1', 'F1.2', 'F1.3']);
  assert.match(lines(w), /story vault-01 \(F1\.1, F1\.2, F1\.3; points named in covers\) -> /);
  assert.equal(run(w, 'check').code, 0);
  put(w.root, '.delivery/stories/vault-01.md', covering('covers: [F1.1=1, F1.2=2]'));
  assert.deepEqual([answers(w).F1, req(w, 'vault/F1').points.map((x) => x.answer)], ['in part', ['proven', 'proven', 'no story']]);
});

test('trace check: covers is refused where a point or a criterion is not there, or an id says otherwise', () => {
  const said = (covers, over) => { const w = checked({ prd: `${POINTED}\n### F3. Lend\n1. a\n2. b\n`, stories: { 'vault-01': covering(covers, over) } }); const c = run(w, 'check'); return [c.code, c.out, req(w, 'vault/F1').points.map((x) => x.answer)]; };
  for (const [covers, why, over] of [['covers: [F1.9=1]', /covers: F1\.9=1, and the plan has no such point/], ['covers: [F1=1]', /F1=1, and the plan has no such point/], ['covers: [F1.1=4]', /the story has no criterion 4/], ['covers: [F1.1=1+4]', /the story has no criterion 4/], ['covers: [F1.1]', /covers: F1\.1, and it is not read: write a point and its criteria/],
    ['covers:\n  - F1.1=1', /the field, which is not one line/], ['Covers: [F1.1=1]', /the field, which is not one line/], ['covers: [F3.1=1]', /its line "requirements: \[\.\.\.\]" does not name F3/], ['covers: [F1.1=1]', /does not name F1/, { requirements: '[F1.2]' }], ['covers: [F1.1=1]', /criterion 1 carries another id/, { criteria: ['`F1.2` — two is seen.'] }], ['covers: [F1.1=1]', /criterion 1 carries another id/, { criteria: ['Two is seen. `F1-2`'] }], ['covers: [F1.1=1]', /criterion 1 carries another id/, { criteria: ['Two (F1.2) is seen.'] }]]) {
    const [code, out, points] = said(covers, over);
    assert.equal(code, 1, covers);
    assert.match(out, why, covers);
    assert.notEqual(points[0], 'proven', covers);
  }
  // one that is wrong leaves the others; one that agrees with the id is counted
  assert.deepEqual(said('covers: [F1.9=1, F1.1=1]')[2], ['proven', 'no story', 'no story']);
  assert.deepEqual(said('covers: [F1.1=1]', { criteria: ['One is seen. `F1-1`'] })[2], ['proven', 'no story', 'no story']);
  assert.deepEqual(said('covers: [F1.1=1]', { criteria: ['`F1` — one is seen.'] })[2], ['proven', 'no story', 'no story']);
  assert.deepEqual(said('covers: [F1.1=1]', { criteria: ['One is seen, as F2 and F1 ask.'] })[2], ['proven', 'no story', 'no story']);
});

test('trace: covers counts only while the story is as it was made ready, on the criteria that passed', () => {
  const w = checked({ prd: POINTED, stories: { 'vault-01': covering('covers: [F1.1=1]') } });
  assert.equal(req(w, 'vault/F1').points[0].answer, 'proven');
  w.mem.beads.get('ex-vault-01').metadata.ready_hash = 'another';
  assert.equal(req(w, 'vault/F1').points[0].answer, 'no story');
  assert.match(unread(w), /its covers names F1\.1, and story vault-01 is not as it was when item ex-vault-01 was made ready, so that is not counted/);
  const none = world({ prd: POINTED, stories: { 'vault-01': covering('covers: [F1.1=1]') }, items: [] });
  assert.match(unread(none), /its covers names F1\.1, and no item carries the story/);
  // a waived criterion is no pass, also one that carries the point and is not named for it
  const part = (covers, criteria) => { const v = world({ prd: POINTED, stories: { 'vault-01': covering(covers, { criteria }) }, items: [item('vault-01', 'merged')] }); waive(v, 'ex-vault-01', [2], [1, 3]); return req(v, 'vault/F1').points[0].answer; };
  const plain = ['One is seen.', 'Two is seen.', 'Three is seen.'];
  assert.deepEqual([part('covers: [F1.1=1]', plain), part('covers: [F1.1=1+2]', plain), part('covers: [F1.1=2, F1.1=1]', plain), part('covers: [F1.1=1]', ['One is seen.', 'One is seen again. `F1-1`', 'Three is seen.'])], ['proven', 'live', 'live', 'live']);
  // in a field the agreed scope does not cover, nothing is named by it
  const list = checked({ prd: POINTED, stories: { 'vault-01': story('vault-01', '', { field: 'requirements:\n  - F1\ncovers: [F1.1=1]\n' }) } });
  assert.match(run(list, 'check').out, /does not name F1, so that is not counted/);
});

// ---------- what a criterion denies, and lines that may be points ----------

const NOT_HERE = ['F1.2 is not built here.', 'F1-2 stays out of scope.', 'F1.2 is not touched.', '`F1-2` — not part of this story.', 'F1.2: later.', 'F1.2 (not yet)', 'The page of F1.2 is not shown yet.', 'Nothing of F1.2 is built.', 'F1.1 is seen, F1.2 is left for another story.', 'Without F1.2.', 'F1.2 — the second one, out of scope.', "F1.2 isn't in this one."];
const HERE = ['F1.2 never shows an old one.', '`F1-2` — no wait is longer than a minute without a note.', 'F1.2 (two is seen, never silent)', 'F1.2: a card that is not known is shown.', 'Nothing is lost. `F1-2`', '`F1-2` — "not-yet" is shown as a word.', 'It says "nothing is lost." `F1-2`'];

test('trace check: covers is refused on a criterion that denies an id, or is only about others', () => {
  const said = (criteria, covers = 'covers: [F1.1=1, F1.2=2]') => { const w = checked({ prd: POINTED, stories: { 'vault-01': covering(covers, { criteria }) } }); const c = run(w, 'check'); return [c.code, c.out, req(w, 'vault/F1').points.map((x) => x.answer)]; };
  for (const x of [...NOT_HERE.slice(0, 8), 'F2 is unchanged.', 'F1.3 is not built here.']) {
    const [code, out, points] = said(['One is seen.', x]);
    assert.equal(code, 1, x);
    assert.match(out, /criterion 2 says that F\d(?:\.\d)? is not built there/, x);
    assert.equal(points[1], 'no story', x);
  }
  for (const x of ['F2 opens a page.', 'It opens the page of F2.', 'F1.3 is seen.', 'As F1-1 does.']) {
    const [code, out, points] = said(['One is seen.', x]);
    assert.equal(code, 1, x);
    assert.match(out, /criterion 2 carries another id/, x);
    assert.equal(points[1], 'no story', x);
  }
  // one that is about the point too, or says what the point never does, is counted
  for (const x of ['Two is seen.', 'F1 shows two, as F2 does.', 'A card is never lost (F1.2).', 'No card is lost that should never be, as F1.2 asks.', 'It shows what should never be there per F1.2.', ...HERE]) assert.deepEqual([said(['One is seen.', x])[0], said(['One is seen.', x])[2][1]], [0, 'proven'], x);
});

test('trace: a criterion that denies an id the field names keeps that id from proven', () => {
  const at = (criteria, requirements = '[F1.1, F1.2]') => { const w = checked({ prd: POINTED, stories: { 'vault-01': covering('phase_note: x', { criteria, requirements }) } }); return [req(w, 'vault/F1'), lines(w)]; };
  for (const x of NOT_HERE) for (const first of ['One is seen.', '`F1.1` — one is seen.']) {
    const [r, out] = at([first, x]);
    assert.notEqual(r.points[1].answer, 'proven', x);
    assert.match(out, /criterion 2 of story vault-01 says that F1\.2 is not built there/, x);
  }
  for (const x of HERE) assert.equal(at(['`F1.1` — one is seen.', x])[0].points[1].answer, 'proven', x);
  // it is a doubt on the requirement, and the id beside it in the sentence keeps its own proof
  const [beside] = at(['F1.1 is seen, not F1.2.', 'F1.2 is seen.']);
  assert.deepEqual(beside.points.map((x) => x.answer), ['proven', 'live', 'no story']);
  assert.match(beside.doubts.join(), /criterion 1 of story vault-01 says that F1\.2 is not built there/);
  // the whole requirement, and one the field does not name
  const plain = (x) => answers(checked({ stories: { 'vault-01': story('vault-01', '[FR-1]', { criteria: ['A player sees it.', x] }) } }))['FR-1'];
  assert.deepEqual([plain('FR-1 is not finished here.'), plain('FR-2 is not touched.'), plain('FR-1 never loses a card.')], ['live', 'proven', 'proven']);
  // the same in an item with no story
  const own = (text) => { const w = world({ items: [loose('ex-a', `Done when: FR-1 ${text}`, { metadata: { initiative: 'vault' } }, ...DONE)] }); prove(w, 'ex-a'); return req(w, 'vault/FR-1'); };
  assert.equal(own('a player sees it.').answer, 'proven');
  assert.notEqual(own('is not built here.').answer, 'proven');
  const both = own('(1) a player sees it; (2) is not finished here.');
  assert.notEqual(both.answer, 'proven');
  const parts = world({ prd: POINTED, items: [{ ...loose('ex-a', 'Do it.', { metadata: { initiative: 'vault' } }, ...DONE) }] });
  parts.mem.beads.get('ex-a').metadata.criteria = ['F1.1 is seen.', 'F1.1 is not finished here.', 'F1.2 is seen.'];
  prove(parts, 'ex-a');
  assert.deepEqual(req(parts, 'vault/F1').points.map((x) => x.answer), ['live', 'proven', 'no story']);
  assert.match(both.doubts.join(), /criterion 2 of item ex-a says that FR-1 is not built there/);
});

test('trace: covers of a story that is superseded or cut names nothing', () => {
  const at = (over) => { const w = world({ prd: POINTED, stories: { 'vault-01': covering(`covers: [F1.1=1${over.status ? ', F1.9=1' : ''}]`, over) }, items: [item('vault-01', ...DONE)] }); prove(w, 'ex-vault-01'); return [req(w, 'vault/F1'), w]; };
  assert.equal(at({})[0].points[0].answer, 'proven');
  for (const [r, w] of [at({ status: 'superseded' }), at({ status: 'dropped' })]) {
    assert.equal(r.points[0].answer, 'no story');
    assert.ok(!r.pieces.some((p) => p.covers && p.covers.length));
    assert.doesNotMatch(unread(w), /covers/);
    assert.equal(run(w, 'check').code, 0);
  }
});

test('trace: a line under a requirement that begins with an id the plan does not list is a doubt on it', () => {
  const again = (text, id = 'F1') => reqs(text).reqs.find((r) => r.id === id).again || null;
  for (const x of ['- F9 one', '- US-1 one', 'AC1: one', 'F2: b', '- Req-7: one', '- FR-IMPORT: one', '- A1 one', '| AC-1 | one |']) assert.ok(again(`### F1. A\nWords.\n\n${x}\n`), x);
  for (const x of ['- F2 one', '- F2: one', 'As F9 does', '- see F9']) assert.equal(again(`### F1. A\nWords.\n\n${x}\n\n### F2. B\n`), null, x);
  for (const x of ['F1 c: one', 'words<br>F1 c: one', '```\nF1 c: one\n```']) assert.ok(again(`### F1. A\nWords.\n\n${x}\n`), x);
  assert.equal(again('### F1. A\nWords.\n\nF2: b\n\n### F2. B\n'), null);
  assert.ok(again('### F1. A\n\n**F1a. x**\n1. one\n   - AC1 z\n2. two\n'));
  // under the point of a requirement, and not under the next one
  assert.deepEqual(['F1', 'F2'].map((id) => Boolean(again('### F1. A\n1. one\n   - AC1 x\n2. two\n\n### F2. B\n', id))), [true, false]);
});

test('trace: two lines under a requirement that begin alike and then count are a doubt', () => {
  const again = (text) => reqs(text).reqs.find((r) => r.id === 'F1').again || null;
  const pairs = [['- AC-1 one', '- AC-2 two'], ['- Goal 1', '- Goal 2'], ['Goal 1 is x', '', 'Goal 2 is y'], ['- Scenario A: x', '- Scenario B: y'], ['- Scenario A x', '- Scenario B y'], ['**A** one', '', '**B** two'], ['- A one', '- B two'], ['- **a** x', '- **b** y'], ['- v1 x', '- v2 y'], ['#### Test 1', 'x', '#### Test 2'], ['| a1 |', '| a2 |'], ['- Must have 1 x', '- Must have 2 y'], ['- Way i x', '- Way ii y'], ['- Goal 1', '- words', '- Goal 7']];
  for (const x of pairs) assert.ok(again(`### F1. A\nWords.\n\n${x.join('\n')}\n`), x.join('/'));
  for (const x of [['- Goal 1 x'], ['- Goal 1 x', '- Goal 1 y'], ['- Goal 1 x', '- Test 2 y'], ['- Save a note', '- Save a page'], ['- A room', '- I want'], ['- one', '- two'], ['- First, x', '- Second, y'], ['- F2 one', '- F3 two'], ['- Goal 1 x', '', '## Next', '', '- Goal 2 y']]) assert.equal(again(`### F1. A\nWords.\n\n${x.join('\n')}\n\n### F2. B\n\n### F3. C\n`), null, x.join('/'));
});

test('trace: a later line that begins with a listed id and then counts is a doubt on it', () => {
  const at = (text) => Object.fromEntries(reqs(`### F1. A\nWords.\n\n### F2. B\n\n## Criteria\n\n${text}\n`).reqs.map((r) => [r.id, r.again || null]));
  // points that are followed, of a second definition
  assert.equal(reqs('### F1. A\nWords.\n\n## Criteria\n\n- F1: 1. one 2. two\n').reqs[0].points.length, 2);
  for (const x of ['- F1: 2. two', '- F1 1. one', '- F1 (a) one', 'F1 needs: (a) x (b) y', '| F1 | 1 | one |', '| Id | Points |\n|--|--|\n| F1 | 1. a 2. b |', '| ID | Points |\n|--|--|\n| F1 | 1. a 2. b |', '- F1 step 2 x', '- `F1` — a) x', '1. F1: 1/ x']) assert.deepEqual([Boolean(at(x).F1), at(x).F2], [true, null], x);
  for (const x of ['- F1 opens a page', '- F1/F2: both 2 pages', 'F1 to F2 are 2 pages', '| F1 | S2 | in A from B: x, in A: y |', '- F2 and F1: 1. one', '- see F1: 1. one']) assert.equal(at(x).F1, null, x);
  assert.equal(reqs('### F1. A\nWords.\n\n## Out of scope\n\n- F1 1. one\n').reqs[0].again, undefined);
});

test('trace: two marks in a row in any later line of a requirement are a doubt, also after a gap', () => {
  const again = (text) => reqs(text).reqs[0].again || null;
  assert.equal(again('- F1: A\n\nIt has (a) one and (b) two.\n'), 3);
  assert.equal(again('- F1: A\n\nIt has (a) one and more.\n'), null);
  assert.equal(again('- F1: A\n\nIt has (b) one and (a) two.\n'), null); // not in their order
});

test('trace: a line or a heading that begins with a word like an id, or holds one before a colon, is told', () => {
  const told = (x) => reqs(`### F1. A\n\n## More\n\n${x}\n`).unread.map((u) => u.id).join();
  for (const [x, id] of [['- Req-7: Import', 'Req-7'], ['* req-7 — Import', 'req-7'], ['1. FR-IMPORT: x', 'FR-IMPORT'], ['### Feature F7: Import', 'F7'], ['#### The Req-7 part: Import', 'Req-7'], ['## Need-3 - x', 'Need-3'], ['- [ ] **Need3**: x', 'Need3'], ['### Feature FR-IMPORT: x', 'FR-IMPORT']]) assert.equal(told(x), id, x);
  for (const x of ['### Feature F1: again', '- F1: again', '- Note: x', '- read-only: x', '- 2026-10: x', '### Import: as Req-7 says', '- Req 7 of them', '### Phase 2: later']) assert.equal(told(x), '', x);
});

test('trace: what the notes of an open epic mention is written in passing, and no doubt', () => {
  const init = { metadata: { roadmap_ref: 'vault' } };
  const at = (over) => { const w = world({ stories: { 'vault-01': story('vault-01', '[FR-1]') }, items: [item('vault-01', ...DONE), loose('ex-e', 'All of it.', { ...init, issue_type: 'epic', ...over })] }); prove(w, 'ex-vault-01'); return [req(w, 'vault/FR-1').answer, lines(w)]; };
  const [answer, out] = at({ notes: 'FR-1 came up today.' });
  assert.equal(answer, 'proven');
  assert.match(out, /written in passing, not named, in item ex-e/);
  for (const over of [{ description: 'After FR-1.' }, { title: 'FR-1 and more' }, { acceptance_criteria: '1. FR-1 is seen.' }, { issue_type: 'task', notes: 'FR-1 came up today.' }, { status: 'in_progress', issue_type: 'bug', notes: 'FR-1 came up.' }]) assert.equal(at(over)[0], 'in part', JSON.stringify(over));
});

test('trace: a denial inside the closing code marks, or in the words before them, counts against the ids in them', () => {
  const at = (x, more = {}) => { const w = checked({ prd: '### F1. Capture\n1. one\n2. two\n', stories: { 'vault-01': covering(more.covers || 'phase_note: x', { criteria: ['One is seen. `F1.1`', x], requirements: more.requirements || '[F1.1, F1.2]' }) } }); return [req(w, 'vault/F1'), run(w, 'check')]; };
  for (const x of ['Two. `F1.2 not built`', 'Two. `F1.2 out of scope`', 'Two. `F1-2, not here`', 'Two. `not F1.2`', 'Two. `F1.1`, `F1.2 later`', 'Two is not built here. `F1.2`', "Two isn't built. `F1.2 failure path`", 'It opens. Two is out of scope. `F1.2`', 'Two comes in another story. `F1.2`', 'As F1.1 shows. Two is not built here. `F1.2`', 'Two is not built here (F1.2).', 'Two is not built here. F1.2.']) {
    const [r] = at(x);
    assert.notEqual(r.answer, 'proven', x);
    assert.notEqual(r.points[1].answer, 'proven', x);
    assert.match(r.doubts.join(), /criterion 2 of story vault-01 says that F1\.2 is not built there/, x);
    const [, check] = at(x, { covers: 'covers: [F1.1=1, F1.2=2]', requirements: '[F1]' });
    assert.equal(check.code, 1, x);
    assert.match(check.out, /F1\.2 is not built there/, x);
  }
  for (const x of ['Two is seen. `F1.2 failure path`', 'Two is seen. `F1.2`', 'A sensor that is quiet is not shown as wrong. `F1.2`', 'The card is never lost. `F1.2, F1.1`', 'FR-9 is not built here. `F1.2`']) assert.equal(at(x)[0].answer, 'proven', x);
});

test('trace: rows of a later table that hold one listed id as a whole cell, and count beside it, are a doubt on it', () => {
  const at = (rows, head = '| N | F | Text |\n|--|--|--|\n') => Object.fromEntries(reqs(`### F1. A\nWords.\n\n### F2. B\n\n## Criteria\n\n${head}${rows.join('\n')}\n`).reqs.map((r) => [r.id, r.again || null]));
  for (const [a, b] of [['1', '2'], ['a', 'b'], ['AC-1', 'AC-2'], ['A', 'B'], ['i', 'ii'], ['(1)', '(2)'], ['**1.**', '**2.**'], ['Goal 1', 'Goal 2'], ['1. one', '2. two'], ['AC1: x', 'AC2: y']]) {
    for (const id of ['F1', '`F1`', '**F1**', 'f-1', '[F1](#a)']) assert.deepEqual(at([`| ${a} | ${id} | one |`, `| ${b} | ${id} | two |`]), { F1: 10, F2: null }, `${a} ${id}`);
    assert.equal(at([`| one | ${a} | F1 |`, `| two | ${b} | F1 |`]).F1, 10);
  }
  assert.equal(at(['| 1 | F1 | one |', '| 2 | F1 | two |'], '').F1, 8);
  for (const rows of [['| 1 | F1 | one |', '| 2 | F2 | two |'], ['| 1 | F1 | one |', '| 2 | F2 | two |', '| 6 | F1 | six |'], ['| 1 | F1 | one |', '| 1 | F1 | two |'], ['| 1 | F1 is seen | one |', "| 2 | F1's threshold | two |"], ['| x | F1 | one |', '| y z | F1 | two |'], ['| 2 rooms | F1 | one |', '| 3 rooms | F1 | two |'], ['| 1 | F1 | one |'], ['| 1 | F1 | one |', '| Goal 2 | F1 | two |']]) assert.equal(at(rows).F1, null, rows.join());
  assert.equal(reqs('### F1. A\nWords.\n\n## Out of scope\n\n| N | F |\n|--|--|\n| 1 | F1 |\n| 2 | F1 |\n').reqs[0].again, undefined);
});

// ---------- a line that begins with a date or a range ----------

// Each reads like a wrapped line, or is numbered by ranges or dates, and each is or may be a point. The text alone cannot
// separate the two, so none is excused.
test('trace: a line that begins with a date or a range is held, however much it reads like the rest of a sentence', () => {
  const long = 'The desk has to do each of the following before the spring opening of it';
  const desk = (body) => `### F1. Desk\n${body}\n`;
  for (const prd of [
    desk(`${long}\n1-1 clerks sign in with their card\n1-2 clerks sign out and the screen is wiped\n1-3 managers can sign any clerk out`),
    desk('The move to the new catalogue has to happen in these steps, on these dates\n2027-01-04 the old catalogue is made read only\n2027-02-01 loans are written to the new one\n2027-03-01 the old catalogue is deleted'),
    desk(`${long}\n1–2 clerks can be signed in at one desk at once`),
    desk(`${long},\n3-4 retries happen before a send is marked failed`),
    desk('Clerks sign in at the desk with their card, and in addition to that,\n10-15 minutes of idle time signs the clerk out'),
    desk('The move to the new catalogue is done when the steps below have all happened\n5 Jan - cutover of the loans desk'),
    desk('The move to the new catalogue is done when the steps below have all happened\n5 Jan. Cutover of the loans desk'),
    desk('1. Clerks sign in at the desk with a staff card and then they see\n   2-3 open loans are warned about before sign out\n2. Clerks sign out'),
    desk('1. Clerks sign in at the desk with a staff card, and the desk keeps\n   a record of each sign in with its time and card\n2-3 reminders are sent before a loan is overdue'),
    desk('The desk prints a receipt for every loan that is recorded at the counter,\n31 Mar old paper cards are destroyed by the librarian in charge'),
    desk('Every clerk who holds a current staff card is able to sign in\n1 Mar the old shared password is switched off at every desk'),
    desk('Scenario: a clerk closes the desk at the end of the day and leaves it\nThe till is counted and the figure is written into the day book by hand\n1 Jan balances are carried into the new year with no manual step'),
    '## Requirements\n\n- F1: the desk prints a receipt for each loan that it records, and\n  1 Mar the old receipt printer is removed from every desk\n',
    desk('**F1a. Readers.** Readers are moved to the new catalogue in the way, and\n1 Mar the old reader cards stop working at every desk\n\n**F1b. Loans.** Loans are moved to the new catalogue in the way, and\n1 Apr the old loan register is deleted and backups kept'),
  ]) {
    const points = reqs(prd).reqs[0].points.map((p) => p.id);
    const w = checked({ prd, stories: { 'vault-01': story('vault-01', `[${points.join(', ') || 'F1'}]`) } });
    assert.equal(answers(w).F1, 'in part', prd);
    assert.match(req(w, 'vault/F1').missing, /are not read/, prd);
  }
});

test('trace: a held date line right under a line of text is told with the way to clear it', () => {
  const above = 'Scenario: a librarian compares the loans of early spring and sees';
  const note = (body) => unread(checked({ prd: `### F1. Desk\n${body}\n`, stories: { 'vault-01': story('vault-01', '[F1]') } }));
  assert.ok(note(`${above}\n4–5 Mar as closed days.`).endsWith('prd.md:3: points under F1 that are not followed (a second list, one inside another, or a line that begins with a number, a letter or an id and is no point that is followed): F1 is never called proven. Line 3 begins with a date, right under a line of text: if it is only a wrapped line of the sentence above, join it to line 2 (move the line break), and it no longer counts'));
  assert.equal(note(`${above} 4–5 Mar as closed days.`), '');
  // after a blank line or a heading, in a table or code, or with no date, there is no sentence to join it to
  for (const body of [`${above}\n\n4 Mar as closed.`, '4 Mar as closed.', `${above}\n4 loans are shown.`, `${above}\n\`\`\`\n7. a\n\`\`\``, `| a | b |\n4 Mar as closed.`]) assert.doesNotMatch(note(body), /wrapped line/, body);
});

test('trace: a role session says when --project was not used, and reads a product it serves', () => {
  const own = world({ stories: { 'vault-01': story('vault-01', '[FR-1]') } });
  const other = world({ prd: '### F1. Another\n' });
  const who = { root: own.root, team: own.team, roleId: 'product-manager' };
  const ran = (servedBy, ...argv) => cli.main([...argv, '--project', other.root], { bd: own.bd, who, verifyRecord: owners, servedDeps: { gitShow: () => JSON.stringify({ roles: [{ id: 'chief-of-staff', retired: true, served_by: servedBy }] }) } });
  const r = ran('/nowhere', 'requirements');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.out.split('\n').slice(0, 2), [`--project ${other.root} was not used: a role session reads its own project and the products it serves (its Chief of Staff is served by /nowhere, not by ${own.root}).`, `Read instead: ${own.root}`]);
  assert.match(r.out, /FR-1 {2}/);
  for (const cmd of ['requirements', 'check']) assert.equal(JSON.parse(ran('/nowhere', cmd, '--json').out).project_not_used.read, own.root);
  // an error says it too, with --json
  const bad = ran('/nowhere', 'check', '--json', '--items', path.join(own.root, 'none.json'));
  assert.equal(bad.code, 2);
  assert.match(bad.out, /^--project \S+ was not used: .*\nRead instead: .*\n\ntrace\.js: /);
  const served = ran(own.root, 'requirements');
  assert.doesNotMatch(served.out, /was not used/);
  assert.match(served.out, /F1 {2}nothing/);
  // its own project, and outside a role session, nothing is said
  assert.doesNotMatch(cli.main(['requirements', '--project', own.root], { bd: own.bd, who, verifyRecord: owners }).out, /was not used/);
  assert.doesNotMatch(cli.main(['requirements', '--project', other.root], { bd: other.bd, who: { root: other.root, team: other.team }, verifyRecord: owners }).out, /was not used/);
});

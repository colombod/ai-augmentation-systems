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
const R = require('./lib/reviews.js');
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
  // who built each, as the review request of its pull request took it down
  for (const pr of new Set(beads.map((b) => b.metadata.merged_pr).filter(Boolean))) R.append(root, pr, { type: 'request', owner: 'builder-1', reviewer: 'reviewer-1', authors: ['dev@pc/builder-1'], beads: beads.filter((b) => b.metadata.merged_pr === pr).map((b) => b.id), at: AT.merged_at }, 'delivery-lead');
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

test('trace: no story names it, where none does, or only one that is superseded or cut', () => {
  const stories = { 'vault-01': story('vault-01', '[FR-1]', { status: 'superseded' }), 'vault-02': story('vault-02', '[FR-3]') };
  const w = world({ prd: plan(['FR-2', 'Sort'], ['FR-3', 'Print']), stories, items: [item('vault-02', 'cut')] });
  assert.deepEqual(answers(w), { 'FR-1': 'no story names it', 'FR-2': 'no story names it', 'FR-3': 'no story names it' });
  assert.equal(req(w, 'vault/FR-2').missing, 'no story names it');
  assert.match(req(w, 'vault/FR-1').missing, /story vault-01 names it and is superseded/);
  assert.match(req(w, 'vault/FR-3').missing, /item ex-vault-02 of story vault-02 is cut/);
});

test('trace: dropped only where the plan\'s own section says so, and not over work that is merged', () => {
  const prd = plan(['FR-2', 'Sort'], ['FR-3', 'Print'], ['FR-4', 'Lend'], ['FR-5', 'Scan'], ['FR-6', 'Trade'], ['FR-7', 'Mail'], ['FR-8', 'Fax'])
    .replace('Lending.', '- `FR-1` — not this year\n- FR-3–FR-4: later\n- Doing FR-5 for other shops\n- `FR-6`\'s second form\n\n## Risks\n\n- FR-2: hard');
  const prioritization = '### Explicitly not doing\n\n| FR | Reason | Owner\'s record (required) |\n| :-- | :-- | :-- |\n| FR-7 | too dear | |\n| FR-8 | too old | dec-chief-of-staff-12 |\n';
  const w = world({ prd, stories: { 'vault-01': story('vault-01', '[FR-1, FR-3]') }, items: [item('vault-01')], files: { '.delivery/initiatives/vault/prioritization.md': prioritization } });
  assert.deepEqual(answers(w), { 'FR-1': 'dropped', 'FR-2': 'no story names it', 'FR-3': 'dropped', 'FR-4': 'dropped', 'FR-5': 'no story names it', 'FR-6': 'no story names it', 'FR-7': 'no story names it', 'FR-8': 'dropped' });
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
  assert.equal(answers(w).F1, 'no story names it');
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
  assert.deepEqual(answers(w), { 'FR-1': 'no record', 'FR-2': 'no record', 'FR-3': 'no story names it', 'FR-4': 'no record', 'FR-5': 'no record', 'FR-6': 'started', 'FR-7': 'no record' });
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

test('trace: a name in a form that is not read is "not read", never "no story names it"', () => {
  const stories = {
    'vault-01': story('vault-01', '[ex-9]', { more: '\n## Context\n\nBuilds FR-1.\n\n## Out of scope\n\nFR-4 is not here.\n' }),
    'vault-02': story('vault-02', '[]', { criteria: ['A player sees what FR-2 asks.'] }),
    'vault-03': story('vault-03', '[]', { more: '\n## Context\n\nFR-3 comes later.\n' }),
  };
  const w = world({ prd: plan(['FR-2', 'Sort'], ['FR-3', 'Print'], ['FR-4', 'Lend']), stories });
  assert.deepEqual(answers(w), { 'FR-1': 'not read', 'FR-2': 'not read', 'FR-3': 'no story names it', 'FR-4': 'no story names it' });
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
  assert.deepEqual(answers(w), { 'FR-1': 'merged', 'FR-2': 'merged', 'FR-3': 'not read', 'FR-4': 'not read', 'FR-5': 'no story names it' });
  assert.deepEqual(req(w, 'vault/FR-5').mentioned, ['item ex-3']);
  assert.match(unread(w), /item ex-4: it writes FR-1 and names no initiative; other, vault each have one/);
});

test('trace: ids repeat across initiatives, and a story counts for its own', () => {
  const files = { '.delivery/initiatives/other/prd.md': PLAN, '.delivery/stories/x-1.md': story('x-1', '[FR-1, vault/FR-2]', { epic: 'Other' }), '.delivery/initiatives/bare/brief.md': '# B\n', '.delivery/initiatives/prose/prd.md': '# P\n\nIt must be quick.\n' };
  const w = world({ files });
  assert.deepEqual(answers(w, 'other'), { 'FR-1': 'started', 'FR-2': 'no story names it' });
  assert.deepEqual(answers(w, 'vault'), { 'FR-1': 'no story names it', 'FR-2': 'started' });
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
  assert.match(r.out, /2 requirements: 1 started, 1 no story names it;/);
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

test('trace check: a story that puts a label that is neither a requirement nor an item in requirements is named, and that alone refuses nothing', () => {
  const w = world({ stories: { 'vault-01': story('vault-01', '[99]'), 'vault-02': story('vault-02', '[bug-fix, FR-1]'), 'vault-03': story('vault-03', '[ZZ-4]'), 'vault-04': story('vault-04', '[FR-2]') }, items: [loose('ex-9', 'x', {})] });
  const r = run(w, 'check');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Stories whose requirements field names no requirement and no item \(3\).*\n {2}\S*vault-01\.md: requirements: 99 \(no requirement id\)\n {2}\S*vault-02\.md: requirements: bug-fix \(no requirement id\)\n {2}\S*vault-03\.md: it names ZZ-4, /);
  assert.deepEqual(JSON.parse(run(w, 'check', '--json').out).labels.map((l) => l.file.split('/').pop()), ['vault-01.md', 'vault-02.md', 'vault-03.md']);
  assert.doesNotMatch(run(world({ stories: { 'vault-01': story('vault-01', '[FR-1]') } }), 'check').out, /names no requirement|asks kept/);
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
  for (const more of ['\n```\nRequirements: FR-1\n```\n', '\n> Requirements: FR-1\n', '\n<!--\nRequirements: FR-1\n-->\n', '\n## Out of scope\n\nRequirements: FR-1\n']) assert.equal(said(more), 'no story names it', more);
  assert.equal(said('\nRequirements: FR-1\n', {}), 'no story names it', 'the field is there, and empty');
  assert.equal(said('\nRequirements: FR-1\n', { field: 'requirements:\n' }), 'no story names it');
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
  assert.deepEqual(answers(w), { F1: 'in part', F1b: 'no story names it', F2: 'proven' });
  assert.match(lines(w), /not proven while: F1b, by its id a part of it, is "no story names it"/);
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
  assert.deepEqual(answers(w), { 'FR-1': 'not read', 'FR-2': 'no story names it' });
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
  assert.deepEqual(answers(w), { 'FR-1': 'no story names it', 'FR-2': 'no story names it' });
  assert.match(lines(w), /Overall: 2 requirements: 2 no story names it\n/);
  assert.match(unread(w), /prd\.md:16: a line begins with an id, and is in no form a requirement is read in/);
  assert.match(unread(w), /prd\/part2\.md: a plan file that is not read/);
  const c = run(w, 'check');
  assert.equal(c.code, 0, 'the story names what the plan does write');
  assert.match(c.out, /vault-01\.md: it names FR-7, which \S*prd\.md:16 writes in a form that is not read/);
});

test('trace: only the whole title of a section drops, and an id defined twice shows both', () => {
  const w = world({ prd: PLAN.replace('## Out of scope', '## Dropped connections\n\n- FR-1: reconnects.\n\n## Out of scope') });
  assert.equal(answers(w)['FR-1'], 'no story names it');
  const twice = checked({ prd: PLAN.replace('| FR-2 | A player sorts a collection', '| FR-1 | Something quite else'), stories: { 'vault-01': story('vault-01', '[FR-1]') } });
  assert.equal(req(twice, 'vault/FR-1').answer, 'in part');
  assert.match(lines(twice), /FR-1 {2}in part {2}A player imports a collection .*\n.*\n {4}also defined as: Something quite else {2}\[prd\.md:8\]\n {4}not proven while: it is defined 2 times/);
});

test('trace: a heading of the plan that says delivered, with no story, is no record', () => {
  const w = world({ prd: '### F1. Capture — delivered\n\n### F2. Parcels delivered on time\n\n### F3. Sort — delivered (on test data)\n\n### F4. Print - shipped (on test data)\n\n### F5. Lend — delivered, one screen left\n', stories: { 'vault-01': story('vault-01', '[F3]') } });
  assert.deepEqual(answers(w), { F1: 'no record', F2: 'no story names it', F3: 'started', F4: 'no record', F5: 'no record' });
  // the word inside a heading is no mark
  const inside = ['Orders: shipped parcels', 'Mail — delivered late', 'Files (released monthly)', 'Lend — not delivered', 'Scan - shipped then recalled', 'Pay, delivered, in part'];
  assert.deepEqual([...new Set(Object.values(answers(world({ prd: inside.map((x, i) => `### F${i + 1}. ${x}\n`).join('\n') }))))], ['no story names it']);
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

test('trace: a role session is refused another project named with --project, and reads a product it serves', () => {
  const own = world({ stories: { 'vault-01': story('vault-01', '[FR-1]') } });
  const other = world({ prd: '### F1. Another\n' });
  const who = { root: own.root, team: own.team, roleId: 'product-manager' };
  const ran = (servedBy, ...argv) => cli.main([...argv, '--project', other.root], { bd: own.bd, who, verifyRecord: owners, servedDeps: { gitShow: () => JSON.stringify({ roles: [{ id: 'chief-of-staff', retired: true, served_by: servedBy }] }) } });
  // no word of its own project that could be taken for an answer about the one named, in the text, the JSON or the exit code
  for (const cmd of ['requirements', 'check']) {
    const r = ran('/nowhere', cmd);
    assert.deepEqual([r.code, r.out], [2, `--project ${other.root} was not used: a role session reads its own project and the products it serves (its Chief of Staff is served by /nowhere, not by ${own.root}).\nNothing is said of any requirement. Without --project this reads ${own.root}.`]);
    const j = ran('/nowhere', cmd, '--json');
    assert.deepEqual([j.code, Object.keys(JSON.parse(j.out)), JSON.parse(j.out).project_not_used.read], [2, ['project_not_used'], own.root]);
  }
  const served = ran(own.root, 'requirements');
  assert.equal(served.code, 0);
  assert.doesNotMatch(served.out, /was not used/);
  assert.match(served.out, /F1 {2}no story names it/);
  // its own project, and outside a role session, nothing is said
  assert.doesNotMatch(cli.main(['requirements', '--project', own.root], { bd: own.bd, who, verifyRecord: owners }).out, /was not used/);
  assert.doesNotMatch(cli.main(['requirements', '--project', other.root], { bd: other.bd, who: { root: other.root, team: other.team }, verifyRecord: owners }).out, /was not used/);
});

test('trace: as a check step, with the role dropped, both commands answer for the project named, and no writer does', () => {
  const { seatedTeam } = require('./testing/seated-team.js');
  const { inSession, tree } = require('./testing/fake-procs.js');
  const seat = seatedTeam('example');
  const cwd = seat.dir('chief-of-staff');
  const procs = inSession(cwd);
  const w = finished();
  const step = { cwd, procs, bd: w.bd, verifyRecord: owners, env: { DELIVERY_NO_FRESH_ROOT: '1', DELIVERY_ROLE_DROPPED: '1' } };
  for (const cmd of ['requirements', 'check']) {
    const r = cli.main([cmd, '--project', w.root, '--json'], step);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual([JSON.parse(r.out).totals.all, JSON.parse(r.out).totals.proven], [2, 1]);
    // it stands in a checkout of the product, which has plans of its own
    const none = cli.main([cmd], step);
    assert.deepEqual([none.code, /a check step names the project/.test(none.out)], [2, true]);
  }
  // the same session with its role is held to its own project, and any other refusal of who runs this stands
  assert.match(cli.main(['check', '--project', w.root], { ...step, env: { DELIVERY_NO_FRESH_ROOT: '1' } }).out, /was not used: a role session reads its own project/);
  const sandbox = tree([{ comm: 'node', cwd }, { comm: 'bash', cwd }, { comm: 'bwrap' }], { sandbox: true });
  assert.throws(() => cli.main(['check', '--project', w.root], { ...step, procs: sandbox, env: { DELIVERY_NO_FRESH_ROOT: '1' } }), (err) => err.code === 'DELIVERY_IDENTITY_REFUSED');
  // the mark opens nothing where the refusal is another one: a sandbox around the command, with the mark set
  assert.throws(() => cli.main(['check', '--project', w.root], { ...step, procs: sandbox }), (err) => err.code === 'DELIVERY_IDENTITY_REFUSED' && !err.dropped);
  // the identity a writer reads is refused as it was
  assert.throws(() => require('./lib/gate-context.js').whoAmI({ cwd, env: step.env, procs, project: w.root }), (err) => err.code === 'DELIVERY_IDENTITY_REFUSED');
});

// ---------- the word where no story names it ----------

test('trace: the answer where no story names a requirement is about the records, and the output says so', () => {
  const w = world({ stories: { 'vault-01': story('vault-01', '[FR-1]') } });
  const says = '"no story names it" is about the records alone: the thing may be built all the same, and has to be looked at to know.';
  for (const cmd of ['requirements', 'check']) assert.ok(run(w, cmd).out.includes(`1 no story names it`) && run(w, cmd).out.includes(says), cmd);
  assert.ok(!T.ANSWERS.includes('nothing'));
  assert.equal(traced(w).totals[T.UNNAMED], 1);
  assert.ok(!run(world({ stories: { 'vault-01': story('vault-01', '[FR-1, FR-2]') } }), 'check').out.includes(says), 'only where the word is used');
});

// ---------- the asks: items that stories name as what they come from ----------

const ASK = { status: 'closed', metadata: { roadmap_ref: undefined, evidence_head: undefined } };
const ask = (over = {}, ...states) => loose('ex-9za', 'The owner asks for a list.', { title: 'A list', parent: null, ...ASK, ...over }, ...states);
const asking = ({ field = '[9za]', a = ask(), more = [], items = [], ...over } = {}) => checked({ stories: { 'vault-01': story('vault-01', field, over) }, items: [item('vault-01', ...DONE), a, ...items], ...more });
const askOf = (w, id = 'ex-9za') => traced(w).asks.find((x) => x.id === id);

test('trace: a story that names an item is listed under it with an answer, and is no wrong id', () => {
  for (const field of ['[9za]', '[ex-9za]', '[EX-9ZA]', '[`ex-9za`]']) {
    const w = asking({ field });
    const a = askOf(w);
    assert.deepEqual([a.answer, a.missing, a.text, a.stories], ['proven', null, 'A list', [{ story: 'vault-01', file: '.delivery/stories/vault-01.md', answer: 'proven' }]], field);
    assert.deepEqual([a.pieces[0].item, a.pieces[0].proof.rows], ['ex-vault-01', ['ev-ex-vault-01-1']]);
    const c = run(w, 'check');
    assert.equal(c.code, 0, c.out);
    assert.doesNotMatch(c.out, /no requirement id|names no requirement and no item/);
    assert.match(c.out, /1 asks kept on items \(1 proven\), named by 1 stories \(1 proven\)/);
    assert.match(lines(w), /\n {2}ex-9za {2}proven {2}A list {2}\[item, closed\]\n {4}proven: story vault-01 -> item ex-vault-01 -> merge/);
    // it says nothing of any requirement, and they say nothing of it
    assert.deepEqual(answers(w), { 'FR-1': 'no story names it', 'FR-2': 'no story names it' });
  }
  const far = (...states) => { const v = world({ stories: { 'vault-01': story('vault-01', '[9za]') }, items: [item('vault-01', ...states), ask()] }); return askOf(v).stories[0].answer; };
  assert.deepEqual([far(), far('merged'), far('merged', 'deployed')], ['started', 'merged', 'live']);
  const none = world({ stories: { 'vault-01': story('vault-01', '[9za]', { status: 'done' }) }, items: [ask()] });
  assert.equal(askOf(none).answer, 'no record');
});

test('trace: an ask is proven only when its item is done with all under it, and no story of it is short', () => {
  const doubt = (o, why, answer = 'in part') => { const w = asking(o); assert.equal(askOf(w).answer, answer, String(why)); assert.match(askOf(w).missing, why); assert.match(lines(w), why); };
  doubt({ a: ask({ status: 'open' }) }, /item ex-9za itself is open/);
  doubt({ a: ask({ status: 'closed' }, 'cut') }, /item ex-9za itself is cut/);
  doubt({ a: ask({ description: 'Done when: (1) a list is seen; (2) it is sorted.' }) }, /item ex-9za states 2 criteria of its own, and no story says which of them it meets/);
  doubt({ a: ask({}, 'merged', 'deployed') }, /item ex-9za has work of its own that is not proven/);
  doubt({ items: [loose('ex-9za.1', 'x', { parent: 'ex-9za' })] }, /items under it are not finished: ex-9za\.1/);
  doubt({ items: [loose('ex-9za.1', 'x', { parent: 'ex-9za', status: 'closed' }), loose('ex-9za.1.1', 'x', { parent: 'ex-9za.1' })] }, /not finished: ex-9za\.1\.1/);
  doubt({ field: '[9za-R2]', a: ask({ description: 'The list:\n1. is seen\n2. is sorted\n' }) }, /stories name only parts of it \(R2\)/);
  doubt({ criteria: ['A player sees a list; ex-9za is not built here.'] }, /criterion 1 of story vault-01 says that ex-9za is not built there/, 'live');
  // a second story that is not finished, cut or replaced
  const second = (text, over) => { const w = checked({ stories: { 'vault-01': story('vault-01', '[9za]'), 'vault-02': text }, items: [item('vault-01', ...DONE), ask(), ...(over || [])] }); return [askOf(w).answer, askOf(w).stories.map((s) => s.answer)]; };
  assert.deepEqual(second(story('vault-02', '[9za]')), ['merged', ['proven', 'started']]);
  assert.deepEqual(second(story('vault-02', '[9za]', { status: 'cut' })), ['in part', ['proven', 'dropped']]);
  assert.deepEqual(second(story('vault-02', '[9za]', { status: 'superseded' })), ['in part', ['proven', 'dropped']]);
  assert.deepEqual(second(story('vault-02', '[9za]'), [item('vault-02', 'cut')]), ['in part', ['proven', 'dropped']]);
  assert.deepEqual(second(story('vault-02', '[9za]').replace('id: vault-02\n', '')), ['in part', ['proven', 'not read']]);
});

test('trace: an ask is held to what a requirement is held to: the agreed scope, a pass on each criterion, the story file', () => {
  const w = asking();
  const b = w.mem.beads.get('ex-vault-01');
  const hash = b.metadata.ready_hash;
  b.metadata.ready_hash = 'another';
  assert.match(askOf(w).missing, /the agreed criteria changed since ready/);
  assert.equal(askOf(w).answer, 'live');
  delete b.metadata.ready_hash;
  assert.match(askOf(w).missing, /has no record of the scope it was made ready with/);
  b.metadata.ready_hash = hash;
  b.status = 'open';
  assert.equal(askOf(w).answer, 'live');
  b.status = 'closed';
  assert.equal(askOf(w).answer, 'proven');
  const list = checked({ stories: { 'vault-01': story('vault-01', '', { field: 'requirements:\n  - ex-9za\n' }) }, items: [item('vault-01', ...DONE), ask()] });
  assert.match(askOf(list).missing, /in a form that its agreed scope does not cover/);
  const part = world({ stories: { 'vault-01': story('vault-01', '[9za]', { criteria: ['One is seen.', 'Two is seen.'] }) }, items: [item('vault-01', 'merged'), ask()] });
  waive(part, 'ex-vault-01', [1], [2]);
  assert.match(askOf(part).missing, /criterion 1 of story vault-01 was waived/);
  // the item that holds the ask may be the one that carries the story
  const same = checked({ stories: { 'vault-01': story('vault-01', '[ex-vault-01]') } });
  assert.equal(askOf(same, 'ex-vault-01').answer, 'proven');
  // the check behind it is in the digest
  const digest = () => { const x = traced(w); return [x.texts, x.records]; };
  const [texts, records] = digest();
  const surface = path.join(w.root, '.delivery/initiatives/vault/surface.json');
  fs.writeFileSync(surface, fs.readFileSync(surface, 'utf8').replace('plain chat', 'another mode'));
  assert.equal(askOf(w).answer, 'live');
  assert.equal(digest()[0], texts);
  assert.notEqual(digest()[1], records);
});

test('trace: what stands beside an ask is read as before, and what names no one item is told', () => {
  const both = asking({ field: '[FR-1, 9za]' });
  assert.deepEqual([answers(both)['FR-1'], askOf(both).answer], ['proven', 'proven']);
  const told = (field, a) => { const w = asking({ field, ...(a || {}) }); return [traced(w).asks.length, unread(w)]; };
  for (const [field, why, a] of [['[bug-fix]', /requirements: bug-fix \(no requirement id\)/], ['[9za-R7]', /requirements: 9za-R7 \(no requirement id: item ex-9za has nothing numbered 7\)/], ['[9za]', /requirements: 9za \(no requirement id: the end of the ids of 2 items\)/, { items: [loose('ey-9za', 'x')] }], ['[x-9za-R2]', /requirements: x-9za-R2 \(no requirement id\)/]]) {
    const [n, out] = told(field, a);
    assert.equal(n, 0, field);
    assert.match(out, why);
  }
  const mixed = asking({ field: '[9za, bug-fix]' });
  assert.equal(askOf(mixed).answer, 'proven');
  assert.match(unread(mixed), /requirements: bug-fix \(no requirement id\)/);
  // two asks on one story, and one initiative at a time
  const two = asking({ field: '[9za, ex-8]', items: [ask({ id: 'ex-8' })] });
  assert.deepEqual(traced(two).asks.map((x) => [x.id, x.answer, x.pieces[0].shares]), [['ex-8', 'proven', ['ex-9za']], ['ex-9za', 'proven', ['ex-8']]]);
  assert.equal(traced(two).asksTotals.stories.all, 1);
  const other = asking({ more: { files: { '.delivery/initiatives/other/prd.md': PLAN } } });
  assert.equal(traced(other, '--initiative', 'vault').asks.length, 1);
  assert.equal(traced(other, '--initiative', 'other').asks.length, 0);
});

test('trace: a word or a number that an item\'s id only ends with names no item', () => {
  const named = (field, id, more = []) => { const w = asking({ field, a: ask({ id }), items: more }); return [traced(w).asks.map((x) => x.id), unread(w)]; };
  for (const [field, id] of [['export', 'ex-data-export'], ['export', 'ex-export'], ['v2', 'ex-v2'], ['7', 'ex-a-7'], ['702', 'ex-702'], ['data-export', 'ex-data-export'], ['ph9', 'ex-team-ph9'], ['9za', 'ex-team-9za'], ['2-R1', 'ex-a-2']]) {
    const [asks, out] = named(`[${field}]`, id);
    assert.deepEqual(asks, [], field);
    assert.match(out, new RegExp(`requirements: ${field} \\(no requirement id: ${field.replace('-R1', '')} is only how the id of item ${id} ends; if that item is meant, write its whole id\\)`));
    assert.deepEqual(named(`[${id}]`, id)[0], [id]);
  }
  // the tracker's own form of a short id, with the levels under it
  for (const id of ['9za', '459t.28', 'hjx.1.6', '702.1']) assert.deepEqual(named(`[${id}]`, `ex-${id}`)[0], [`ex-${id}`]);
  // a prefix of several words, and one id from another tracker among them
  const long = [loose('my-app-1ab', 'x'), loose('my-app-2ab', 'x'), loose('my-app-3ab', 'x')];
  const w = checked({ stories: { 'vault-01': story('vault-01', '[9za]') }, items: [item('vault-01', ...DONE), ...long, ask({ id: 'my-app-9za' })] });
  assert.deepEqual(traced(w).asks.map((x) => x.id), ['my-app-9za']);
  // a tracker whose ids are in capitals
  assert.deepEqual(named('[EX-9]', 'ex-9')[0], ['ex-9']);
});

// ---------- an item that writes ids and names no plan ----------

test('trace: an item that writes ids of several plans and names none is told once, and not on each requirement', () => {
  const files = { '.delivery/initiatives/other/prd.md': plan(['FR-2', 'Sort'], ['FR-3', 'Only here']) };
  const none = loose('ex-n', 'After FR-1 to FR-3, a look back.', {}); delete none.metadata.roadmap_ref;
  const w = checked({ stories: { 'vault-01': story('vault-01', '[FR-1]') }, items: [item('vault-01', ...DONE), none], files });
  const out = lines(w);
  assert.equal(out.split('ex-n').length - 1, 2, 'once under "Not read", and where nothing else keeps a requirement from proven');
  assert.match(out, /\n {2}item ex-n: it writes 3 ids \(FR-1 to FR-3\) and names no initiative; other, vault have some of them, so it counts for none, and is told here once\n/);
  assert.deepEqual(answers(w, 'other'), { 'FR-1': 'no story names it', 'FR-2': 'no story names it', 'FR-3': 'no story names it' });
  assert.equal(req(w, 'other/FR-1').missing, 'no story names it');
  assert.equal(req(w, 'other/FR-3').mentioned, undefined);
  // never proven in the doubt
  assert.equal(req(w, 'vault/FR-1').answer, 'in part');
  assert.equal(req(w, 'vault/FR-1').missing, 'its id is written by item ex-n, which does not say whose requirement it means');
  w.mem.beads.get('ex-n').status = 'closed';
  assert.equal(answers(w)['FR-1'], 'proven');
  // one that names its plan is read as before
  const says = loose('ex-n', 'After FR-1 to FR-2.', { metadata: { initiative: 'vault', evidence_head: undefined } });
  assert.deepEqual(req(checked({ stories: { 'vault-01': story('vault-01', '[FR-1]') }, items: [item('vault-01', ...DONE), says], files }), 'vault/FR-2').mentioned, ['item ex-n']);
});

// ---------- a done-when that a note extended ----------

test('trace: a dated note that extends the done-when of an item names the requirement, and never proves it', () => {
  const files = { '.delivery/initiatives/other/prd.md': PLAN };
  const SAID = '2026-10-09 delivery-lead: the plan is merged. Added FR-2: the order is kept. Done-when for a is now FR-1 plus FR-2.';
  const at = (notes, over = {}, states = DONE, act = () => {}) => {
    const w = world({ items: [loose('ex-a', 'Done when: FR-1 a player sees the count.', { closed_at: '2026-10-12T09:00:00Z', ...over, notes, metadata: { initiative: 'vault', ...(over.metadata || {}) } }, ...states)], files });
    if (states === DONE) prove(w, 'ex-a');
    act(w); return w;
  };
  const w = at(`2026-10-08 delivery-lead: filed.\n${SAID}\n2026-10-10 delivery-lead: PR 7 merged as abcdef1.`);
  assert.deepEqual(answers(w), { 'FR-1': 'proven', 'FR-2': 'live' });
  const r = req(w, 'vault/FR-2');
  assert.deepEqual([r.pieces[0].note, r.pieces[0].merge.pr, r.pieces[0].proof.rows, r.mentioned], [{ at: '2026-10-09', by: 'delivery-lead' }, '7', [], undefined]);
  assert.equal(r.missing, 'the done-when of item ex-a was extended to FR-2 by a note, and no check of the item was made on it: it counts as far as that item is, and a story or a tie on another item does not clear that');
  assert.match(lines(w), /FR-2 {2}live .*\n {4}live: its done-when was extended to it by a note of 2026-10-09 \(delivery-lead\) -> item ex-a -> merge abcdef1 \(PR 7\) -> live at abcdef1 -> missing: the done-when/);
  assert.equal(run(w, 'check').code, 0);
  assert.equal(answers(at(SAID, {}, ['merged']))['FR-2'], 'merged');
  assert.equal(answers(at(SAID, { closed_at: null }, []))['FR-2'], 'started');
  // what is not that sentence, not in its place, or not of those two roles is only a mention
  for (const notes of ['2026-10-09 delivery-lead: Added FR-2.', '2026-10-09 delivery-lead: after FR-2.', '2026-10-09 product-manager: copy FR-2 into the done-when.', SAID.replace('is now', 'should be'), SAID.replace('is now', 'is not'), SAID.replace('FR-1 plus FR-2.', 'FR-1, and not FR-2.'), SAID.replace('FR-1 plus FR-2.', 'clearer than FR-2.'), SAID.replace('for a', 'for ex-b'),
    SAID.replace('delivery-lead', 'builder-3'), SAID.replace('delivery-lead', 'builder-3 -> delivery-lead'), SAID.replace('2026-10-09 ', ''), SAID.replace('2026-10-09', '2026-10-11'), SAID.replace('2026-10-09', '2026-10-13'),
    `2026-10-10 delivery-lead: live.\n${SAID}`, `2026-10-09 delivery-lead: PR 7 merged as abcdef1.\n${SAID}`, `${SAID}\n2026-10-10 product-manager: Done-when is now FR-1.`]) {
    const v = at(notes);
    assert.equal(answers(v)['FR-2'], 'no story names it', notes);
    assert.equal(answers(v)['FR-1'], 'proven', notes);
  }
  // an item of another initiative, of none, one that is cut or only checks another, and one whose scope is a story
  assert.equal(answers(at(SAID, { metadata: { initiative: 'other', roadmap_ref: undefined } }))['FR-2'], 'no story names it');
  assert.equal(answers(at(SAID, { metadata: { initiative: 'other', roadmap_ref: undefined } }), 'other')['FR-2'], 'live');
  assert.equal(answers(at(SAID.replace('FR-1 plus FR-2', 'FR-1 plus other/FR-2')), 'other')['FR-2'], 'no story names it');
  assert.equal(answers(at(SAID, { metadata: { initiative: undefined, roadmap_ref: undefined } }))['FR-2'], 'no story names it');
  assert.equal(answers(at(SAID, {}, ['cut']))['FR-2'], 'no story names it');
  assert.equal(answers(at(SAID, { metadata: { reality_check_for: 'ex-b' } }, []))['FR-2'], 'no story names it');
  const s = finished(); s.mem.beads.get('ex-vault-01').notes = SAID.replace(' for a', '');
  assert.equal(answers(s)['FR-2'], 'no story names it');
  // beside work that proves it, it is one more piece that is not checked
  const two = checked({ stories: { 'vault-01': story('vault-01', '[FR-2]') }, items: [item('vault-01', ...DONE), loose('ex-a', 'Done when: FR-1 a player sees the count.', { notes: SAID, metadata: { initiative: 'vault' } }, ...DONE)] });
  assert.equal(answers(two)['FR-2'], 'live');
  // so does one that is open and not merged, and a tie on the finished item does not clear it
  const open = checked({ stories: { 'vault-01': story('vault-01', '[FR-2]') }, items: [item('vault-01', ...DONE), loose('ex-a', 'Done when: FR-1 a player sees the count.', { notes: SAID, metadata: { initiative: 'vault' } })] });
  assert.equal(answers(open)['FR-2'], 'merged');
  assert.equal(tie(open, 'vault/FR-2').code, 0);
  assert.equal(answers(open)['FR-2'], 'merged');
  assert.match(lines(open), /it counts as far as that item is, and a story or a tie on another item does not clear that/);
});

// ---------- finished work tied to a requirement afterwards ----------

const WHEN = '2026-10-13T08:00:00Z';
const evidence = (w, role, ...argv) => E.main(argv, { cwd: w.root, env: process.env, bd: w.bd, who: { root: w.root, team: w.team, roleId: role, instance: role, actor: `dev@pc/${role}`, roleDir: null }, now: WHEN, verifyRecord: owners });
const tie = (w, requirement, criterion = '1', { role = 'product-manager', id = 'ex-vault-01', more = [] } = {}) => evidence(w, role, 'tie', id, '--requirement', requirement, '--criterion', criterion, ...(more.includes('--reason') ? [] : ['--reason', 'the same list']), ...more);
const finished = (over = {}, o = {}) => checked({ stories: { 'vault-01': story('vault-01', '[FR-1]', over) }, ...o });
// a row put into the evidence of an item past the command, chain and recorded head and all
const { addRow } = require('./testing/gate-fixture.js');
const forge = (w, row, id = 'ex-vault-01') => {
  const criteria = G.parseStory(fs.readFileSync(path.join(w.root, '.delivery/stories/vault-01.md'), 'utf8')).criteria;
  const c = finished(); assert.equal(tie(c, 'vault/FR-2').code, 0);
  const { words } = G.readEvidence(c.root, 'ex-vault-01').pop();
  return addRow(w.root, w.mem, id, { type: 'tie', requirement: 'vault/FR-2', criteria: [{ n: 1, hash: G.criterionHash(criteria[0]) }], words, reason: 'the same list', by: 'product-manager', actor: 'dev@pc/product-manager', at: WHEN, ...row });
};

test('trace: finished work is tied to a requirement with no change to its story, and the tie says who made it', () => {
  const w = finished();
  const file = path.join(w.root, '.delivery/stories/vault-01.md');
  const [was, hash] = [fs.readFileSync(file, 'utf8'), w.mem.beads.get('ex-vault-01').metadata.ready_hash];
  assert.equal(answers(w)['FR-2'], 'no story names it');
  const digest = traced(w).records;
  const r = tie(w, 'vault/FR-2', '1', { more: ['--reason', 'the same list is sorted'] });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /ex-vault-01 is tied to vault\/FR-2 by criteria 1, as said by dev@pc\/product-manager\. The scope of its story is as it was/);
  assert.deepEqual([fs.readFileSync(file, 'utf8'), w.mem.beads.get('ex-vault-01').metadata.ready_hash], [was, hash]);
  assert.deepEqual(answers(w), { 'FR-1': 'proven', 'FR-2': 'proven' });
  const [p] = req(w, 'vault/FR-2').pieces;
  assert.deepEqual(p.tie, { row: 'ev-ex-vault-01-2', by: 'dev@pc/product-manager', role: 'product-manager', at: WHEN, criteria: [1], words: [{ n: 1, text: 'A player drops a file and sees how many cards came in.' }], reason: 'the same list is sorted', builder: false });
  assert.match(lines(w), /FR-2 {2}proven .*\n {4}proven: tied to it afterwards by dev@pc\/product-manager on 2026-10-13 \(criteria 1; "the same list is sorted"\) -> story vault-01 -> item ex-vault-01 -> merge .* -> proof ev-ex-vault-01-1 \(1 of 1 criteria\)\n {6}criterion 1 says: "A player drops a file and sees how many cards came in\."\n {4}shares its proof with FR-1\n/);
  assert.match(r.out, /criterion 1 says: "A player drops a file and sees how many cards came in\."\nTake it back with evidence\.js untie/);
  assert.deepEqual(req(w, 'vault/FR-1').sharesProof, ['vault/FR-2']);
  assert.notEqual(traced(w).records, digest);
  // the gates read the item as they did
  assert.equal(evidence(w, 'delivery-lead', 'check', 'ex-vault-01').code, 0);
  assert.equal(run(w, 'check').code, 0);
  // taken back, by a row beside it
  assert.equal(evidence(w, 'product-manager', 'untie', 'ex-vault-01', '--requirement', 'vault/FR-2').code, 2);
  assert.equal(evidence(w, 'product-manager', 'untie', 'ex-vault-01', '--requirement', 'vault/FR-2', '--reason', 'wrong').code, 0);
  assert.equal(answers(w)['FR-2'], 'no story names it');
  assert.match(evidence(w, 'product-manager', 'untie', 'ex-vault-01', '--requirement', 'vault/FR-2', '--reason', 'wrong').out, /is not tied to vault\/FR-2/);
});

test('trace: a tie proves no more than the item\'s own rows prove', () => {
  const at = (w) => { const r = tie(w, 'vault/FR-2'); assert.equal(r.code, 0, r.out); return req(w, 'vault/FR-2'); };
  const closed = (...states) => { const w = world({ stories: { 'vault-01': story('vault-01', '[FR-1]') }, items: [item('vault-01', ...states)] }); w.mem.beads.get('ex-vault-01').status = 'closed'; return w; };
  assert.deepEqual([at(closed()).answer, at(closed('merged')).answer, at(closed(...DONE)).answer], ['no record', 'merged', 'live']);
  assert.match(at(closed()).missing, /no merge recorded, and it is closed as done/);
  // a waived criterion, among those named or among those that carry the id
  const part = (criteria, ns) => { const w = world({ stories: { 'vault-01': story('vault-01', '[FR-1]', { criteria }) }, items: [item('vault-01', 'merged')] }); waive(w, 'ex-vault-01', [2], [1]); assert.equal(tie(w, 'vault/FR-2', ns).code, 0); return req(w, 'vault/FR-2').answer; };
  assert.deepEqual([part(['One is seen.', 'Two is seen.'], '1'), part(['One is seen.', 'Two is seen.'], '1,2'), part(['One is seen.', 'Two is seen. `FR-2`'], '1'), part(['One is seen.', 'Two is seen, as FR-2 asks.'], '1')], ['proven', 'live', 'live', 'live']);
  const single = world({ prd: POINTED, stories: { 'vault-01': story('vault-01', '[F1.1]', { criteria: ['One is seen.', '`F2.1` — one is seen.'] }) }, items: [item('vault-01', 'merged')] });
  waive(single, 'ex-vault-01', [2], [1]);
  assert.equal(tie(single, 'vault/F2').code, 0);
  assert.equal(req(single, 'vault/F2').answer, 'live', 'the one point of it is on a criterion that was waived');
  // it is one piece beside the others: a story that is not finished keeps it from proven, and so does the item opened again
  const two = checked({ stories: { 'vault-01': story('vault-01', '[FR-1]'), 'vault-02': story('vault-02', '[FR-2]') }, items: [item('vault-01', ...DONE), item('vault-02')] });
  assert.equal(at(two).answer, 'merged');
  const w = finished(); assert.equal(at(w).answer, 'proven');
  const b = w.mem.beads.get('ex-vault-01');
  b.metadata.merged_at = '2026-10-14T08:00:00Z';
  assert.equal(req(w, 'vault/FR-2').answer, 'live');
  b.metadata.merged_at = AT.merged_at; b.metadata.ready_hash = 'another';
  assert.equal(req(w, 'vault/FR-2').answer, 'live');
  // the points of a requirement: each has to be named
  const p = checked({ prd: POINTED, stories: { 'vault-01': story('vault-01', '[F2]', { criteria: ['One is seen.', 'Two is seen.'] }) } });
  assert.equal(tie(p, 'vault/F1').code, 0);
  assert.equal(req(p, 'vault/F1').answer, 'in part');
  assert.equal(tie(p, 'vault/F1.1').code, 0); assert.equal(tie(p, 'vault/F1.2', '1,2').code, 0);
  assert.deepEqual(req(p, 'vault/F1').points.map((x) => x.answer), ['proven', 'proven', 'no story']);
  assert.equal(req(p, 'vault/F1').answer, 'in part');
  assert.equal(tie(p, 'vault/F1.3', '2').code, 0);
  assert.equal(req(p, 'vault/F1').answer, 'proven');
});

test('trace: an item with no story is tied by its own criteria', () => {
  const init = { metadata: { initiative: 'vault', evidence_head: undefined } };
  const w = world({ items: [loose('ex-a', 'Done when: (1) a player sees it; (2) FR-1 a player sees the count.', init, ...DONE)] });
  prove(w, 'ex-a');
  assert.deepEqual(answers(w), { 'FR-1': 'proven', 'FR-2': 'no story names it' });
  assert.equal(tie(w, 'vault/FR-2', '2', { id: 'ex-a' }).code, 1);
  assert.equal(tie(w, 'vault/FR-2', '1', { id: 'ex-a' }).code, 0);
  assert.deepEqual([req(w, 'vault/FR-2').answer, req(w, 'vault/FR-2').pieces[0].proof.rows], ['proven', ['ev-ex-a-1']]);
});

test('trace: a tie settles what the same finished story carries and its field does not name', () => {
  const w = finished({ criteria: ['A player sees it. `FR-1`', 'A player sorts it. `FR-2`'] });
  assert.equal(answers(w)['FR-2'], 'not read');
  assert.equal(tie(w, 'vault/FR-2', '2').code, 0);
  assert.equal(answers(w)['FR-2'], 'proven');
  // another story that carries it stays a doubt
  const two = checked({ stories: { 'vault-01': story('vault-01', '[FR-1]'), 'vault-02': story('vault-02', '[]', { criteria: ['`FR-2` — a player sorts it.'], status: 'done' }) }, items: [item('vault-01', ...DONE)] });
  assert.equal(tie(two, 'vault/FR-2').code, 0);
  assert.equal(answers(two)['FR-2'], 'in part');
});

test('trace: a tie by the one who built the work is shown as that, and proves nothing', () => {
  const w = finished();
  w.mem.beads.get('ex-vault-01').metadata.authors = [{ actor: 'dev@pc/delivery-lead', role: 'delivery-lead' }];
  // rows by an author do not count either, so the checks are the Reality Checker's word here: only the tie is looked at
  const r = tie(w, 'vault/FR-2', '1', { role: 'delivery-lead' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /You built ex-vault-01, so this is shown as the builder's and proves nothing until somebody else ties it/);
  w.mem.beads.get('ex-vault-01').metadata.authors = [{ actor: 'dev@pc/product-manager', role: 'product-manager' }];
  assert.equal(tie(w, 'vault/FR-2', '1').code, 0);
  assert.equal(req(w, 'vault/FR-1').answer, 'proven');
  assert.equal(req(w, 'vault/FR-2').answer, 'live');
  assert.match(lines(w), /live: tied to it afterwards by dev@pc\/product-manager, who built it, on 2026-10-13 .*missing: the tie was made by dev@pc\/product-manager, who built item ex-vault-01: somebody else has to say it/);
  // somebody else says it
  assert.equal(tie(w, 'vault/FR-2', '1', { role: 'delivery-lead' }).code, 0);
  assert.equal(req(w, 'vault/FR-2').answer, 'proven');
});

test('trace: who built the work is read from the record of its review, and not from who the item is assigned to now', () => {
  const w = finished();
  const b = w.mem.beads.get('ex-vault-01');
  // reassigned to somebody else after the product manager built it: the request of its pull request still says so
  b.assignee = 'dev@pc/product-manager';
  R.append(w.root, '7', { type: 'request', owner: 'product-manager', authors: ['dev@pc/product-manager'], beads: ['ex-vault-01'], at: AT.merged_at }, 'delivery-lead');
  assert.equal(tie(w, 'vault/FR-2').code, 0);
  assert.equal(req(w, 'vault/FR-2').answer, 'live');
  b.assignee = 'dev@pc/builder-1';
  assert.equal(req(w, 'vault/FR-2').answer, 'live');
  assert.match(req(w, 'vault/FR-2').missing, /made by dev@pc\/product-manager, who built item ex-vault-01/);
  // no record of who built it, one of another pull request, one that names other items, or a chain that was edited
  const dir = (v) => path.join(v.root, '.delivery/reviews/prs/7');
  const again = (row) => (v) => { fs.rmSync(dir(v), { recursive: true }); R.append(v.root, row.pr || '7', { type: 'request', owner: 'builder-1', authors: [], beads: ['ex-vault-01'], at: AT.merged_at, ...row }, 'delivery-lead'); };
  for (const act of [(v) => fs.rmSync(dir(v), { recursive: true }), again({ pr: '8' }), again({ beads: ['ex-vault-02'] }), again({ owner: null }), (v) => fs.appendFileSync(path.join(dir(v), 'delivery-lead.ndjson'), '{}\n')]) {
    const v = finished(); act(v);
    const r = tie(v, 'vault/FR-2');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Who built ex-vault-01 is not recorded, so this goes no further than live/);
    assert.equal(req(v, 'vault/FR-1').answer, 'proven');
    assert.equal(req(v, 'vault/FR-2').answer, 'live');
    assert.match(req(v, 'vault/FR-2').missing, /who built item ex-vault-01 is not recorded .*, so whether dev@pc\/product-manager did is not known/);
    // a stamp on the item adds a name, and says nothing of who else built it
    v.mem.beads.get('ex-vault-01').metadata.authors = [{ actor: 'dev@pc/builder-1', role: 'builder' }];
    assert.equal(req(v, 'vault/FR-2').answer, 'live');
  }
  // every pull request it was merged by, and not the last alone: one that was merged with no review request
  const state = (v, pr) => assert.equal(evidence(v, 'delivery-lead', 'state', 'ex-vault-01', 'merged', '--pr', pr, '--sha', AT.merged_sha).code, 0);
  const asked = (v, pr, who, beads = ['ex-vault-01']) => R.append(v.root, pr, { type: 'request', owner: who, authors: [], beads, at: AT.merged_at }, 'delivery-lead');
  const two = finished();
  state(two, '5'); state(two, '7'); state(two, '7');
  const m = two.mem.beads.get('ex-vault-01').metadata;
  assert.deepEqual([m.merged_pr, m.merged_before], ['7', ['7', '5']]);
  Object.assign(m, { merged_at: AT.merged_at });
  assert.equal(tie(two, 'vault/FR-2').code, 0);
  assert.equal(req(two, 'vault/FR-2').answer, 'live');
  assert.match(req(two, 'vault/FR-2').missing, /who built item ex-vault-01 is not recorded for pull request 5 \(no review request says it\)/);
  asked(two, '5', 'builder-2');
  assert.equal(req(two, 'vault/FR-2').answer, 'proven');
  asked(two, '5', 'product-manager');
  assert.match(req(two, 'vault/FR-2').missing, /made by dev@pc\/product-manager, who built item/);
  // the same where only a recorded merge, its notes or its close tell of it
  for (const act of [(v) => R.append(v.root, '4', { type: 'merged', beads: ['ex-vault-01'], at: AT.merged_at }, 'delivery-lead'), (v) => { v.mem.beads.get('ex-vault-01').notes = '2026-10-09 delivery-lead: PR 4 is merged.'; }, (v) => { v.mem.beads.get('ex-vault-01').close_reason = 'merged as PR #4 and PR 7'; }]) {
    const v = finished(); assert.equal(tie(v, 'vault/FR-2').code, 0);
    assert.equal(req(v, 'vault/FR-2').answer, 'proven');
    act(v);
    assert.match(req(v, 'vault/FR-2').missing || '', /is not recorded for pull request 4/);
    assert.equal(req(v, 'vault/FR-2').answer, 'live');
  }
  // one that its notes tell of and that was built for another item is not its own
  const other = finished(); other.mem.beads.get('ex-vault-01').notes = 'PR 4 is merged.'; asked(other, '4', 'builder-2', ['ex-b']);
  assert.equal(tie(other, 'vault/FR-2').code, 0);
  assert.equal(req(other, 'vault/FR-2').answer, 'proven');
});

test('trace: a tie does not outlive what the plan writes under the requirement', () => {
  const table = (cell, prio = 'must') => `| ID | Requirement | Scenario | Priority |\n|--|--|--|--|\n| F1 | Export | ${cell} | ${prio} |\n| F2 | Print | on paper | must |\n`;
  const cases = [
    ['a line under the heading', '### F1. Export\nA player exports a collection.\n', '### F1. Export\nA player exports a collection as PDF, signed, and by email.\n'],
    ['a second paragraph', '### F1. Export\nA player exports.\n', '### F1. Export\nA player exports.\n\nThe export is also encrypted.\n'],
    ['one more bullet', '### F1. Export\n- as CSV\n', '### F1. Export\n- as CSV\n- as PDF\n'],
    ['another cell of its row', table('a CSV file'), table('a signed PDF by email')],
    ['its priority', table('a CSV file', 'could'), table('a CSV file')],
    ['a lower heading', '### F1. Export\nAs CSV.\n', '### F1. Export\nAs CSV.\n\n#### Format\n\nSigned.\n'],
    ['a part of it', '### F1. Export\n**F1a. File.** as CSV\n', '### F1. Export\n**F1a. File.** as CSV\nand signed\n'],
    ['under a list line', '- `F1` — Export\n  as CSV\n', '- `F1` — Export\n  as PDF\n'],
    ['beside a list line', '- `F1` — Export\n\nAs CSV.\n', '- `F1` — Export\n\nAs PDF.\n'],
    ['a bullet that reads as an id', '### F1. Export\n- AC-1: as CSV\n', '### F1. Export\n- AC-1: as signed PDF\n'],
    ['one under a list line', '- F1: Export\n  - AC-1: as CSV\n', '- F1: Export\n  - AC-1: as signed PDF\n'],
    ['a word like an id', '### F1. Export\n- CSV-1: comma separated\n', '### F1. Export\n- CSV-1: signed PDF\n'],
    ['one under a list line', '- F1: Export\n  - UTF-8: all names\n', '- F1: Export\n  - UTF-8: ascii only\n'],
    ['one with a tab', '- F1: Export\n\t- AC-1: as CSV\n\t  and more\n', '- F1: Export\n\t- AC-1: as CSV\n\t  and less\n'],
    ['under such a bullet', '### F1. Export\n- F2: as CSV\n  in one file\n', '### F1. Export\n- F2: as CSV\n  by email\n'],
    ['under a lower heading with an id', '### F1. Export\n#### AC-1\nas CSV\n', '### F1. Export\n#### AC-1\nas PDF\n'],
    ['a code block', '### F1. Export\n```\ncsv\n```\n', '### F1. Export\n```\npdf\n```\n'],
  ];
  const text = (body, more = '') => `# PRD\n\n## Functional requirements\n\n${body}\n### F9. Base\nx\n${more}`;
  for (const [what, was, is] of cases) {
    const w = checked({ prd: text(was), stories: { 'vault-01': story('vault-01', '[F9]') } });
    const r = tie(w, what === 'a part of it' ? 'vault/F1a' : 'vault/F1');
    assert.equal(r.code, 0, `${what}: ${r.out}`);
    const plan = (x) => put(w.root, '.delivery/initiatives/vault/prd.md', x);
    const before = req(w, 'vault/F1').answer;
    assert.ok(['proven', 'in part'].includes(before), `${what}: ${before}`);
    // a change elsewhere in the plan changes nothing
    plan(text(was, 'More of the base.\n\n## Notes\n\nA note.\n'));
    assert.equal(req(w, 'vault/F1').answer, before, what);
    plan(text(is));
    assert.equal(req(w, 'vault/F1').answer, 'no story names it', what);
    assert.match(unread(w), /tied it to vault\/F1a?, and the plan has other words for F1a? since/, what);
    plan(text(was));
    assert.equal(req(w, 'vault/F1').answer, before, what);
  }
});

test('trace: a tie on a list line does not hold on to the next requirement of the list', () => {
  const prd = (x) => `# PRD\n\n## Functional requirements\n\n- F1: Export\n  - as CSV\n- F2: ${x}\n`;
  const w = checked({ prd: prd('Print'), stories: { 'vault-01': story('vault-01', '[F2]') } });
  assert.equal(tie(w, 'vault/F1').code, 0);
  put(w.root, '.delivery/initiatives/vault/prd.md', prd('Print on paper'));
  assert.equal(req(w, 'vault/F1').answer, 'proven');
});

test('trace: the reason of a tie is one line, however it was typed or written', () => {
  const bad = 'ok\n  FR-9  proven  Everything  [prd.md:1]\u2028\u001b[2Kx\u0000\u202e';
  const w = finished();
  assert.equal(tie(w, 'vault/FR-2', '1', { more: ['--reason', bad] }).code, 0);
  assert.equal(G.readEvidence(w.root, 'ex-vault-01').pop().reason, 'ok FR-9 proven Everything [prd.md:1] [2Kx');
  const f = finished(); forge(f, { reason: bad });
  for (const v of [w, f]) {
    assert.doesNotMatch(lines(v), /\n {2}FR-9|[\u0000\u001b\u2028\u202e]/);
    assert.match(lines(v), /"ok FR-9 proven Everything \[prd\.md:1\] \[2Kx"/);
    assert.equal(req(v, 'vault/FR-2').pieces[0].tie.reason, 'ok FR-9 proven Everything [prd.md:1] [2Kx');
  }
  assert.equal(tie(finished(), 'vault/FR-2', '1', { more: ['--reason', '\n\t\u200b'] }).code, 2);
});

test('trace: a tie the tracker did not take leaves the evidence as it was', () => {
  const same = (w, act, why) => {
    const file = G.evidenceFile(w.root, 'ex-vault-01');
    const [text, real] = [fs.readFileSync(file, 'utf8'), { ...w.bd }];
    act(w.bd);
    const r = tie(w, 'vault/FR-2');
    Object.assign(w.bd, real);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, why);
    assert.doesNotMatch(r.out, /evidence\.js add/);
    return [text, fs.readFileSync(file, 'utf8')];
  };
  const w = finished();
  const [was, is] = same(w, (bd) => { bd.update = () => { throw new Error('database is locked'); }; }, /nothing is changed for ex-vault-01: bd did not take the write \(database is locked\)\. Run the same command again/);
  assert.equal(is, was);
  assert.deepEqual(answers(w), { 'FR-1': 'proven', 'FR-2': 'no story names it' });
  // it answered no more: what it holds is not known, so the row stays and that is said
  const u = finished();
  const [a, b] = same(u, (bd) => { const { update } = bd; let n = 0; bd.update = (...x) => { if (!n++) return update(...x); bd.show = () => { throw new Error('gone'); }; throw new Error('gone'); }; }, /whether the tracker recorded it is not known .*run evidence\.js check ex-vault-01/);
  assert.ok(b.length > a.length);
  // taken although it answered with an error
  const t = finished(); const { update } = t.bd;
  t.bd.update = (...x) => { update(...x); throw new Error('late'); };
  assert.equal(tie(t, 'vault/FR-2').code, 0);
  assert.equal(answers(t)['FR-2'], 'proven');
});

test('trace: a tie is made in the session\'s own project alone, and a --project for another is refused', () => {
  const w = finished(); const other = finished();
  for (const cmd of [(p) => tie(w, 'vault/FR-2', '1', { more: ['--project', p] }), (p) => evidence(w, 'product-manager', 'untie', 'ex-vault-01', '--requirement', 'vault/FR-2', '--reason', 'x', '--project', p)]) {
    const r = cmd(other.root);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /--project .* was not used, and nothing is written: a role session ties work in its own project alone/);
  }
  assert.equal(G.readEvidence(w.root, 'ex-vault-01').length, 1);
  assert.equal(tie(w, 'vault/FR-2', '1', { more: ['--project', w.root] }).code, 0);
});

test('trace: a tie that does not hold is refused where it is made', () => {
  const files = { '.delivery/initiatives/other/prd.md': PLAN };
  const no = (w, why, ...a) => { const n = G.readEvidence(w.root, 'ex-vault-01').length; const r = tie(w, ...a); assert.equal(r.code, 1, r.out); assert.match(r.out, why); assert.equal(G.readEvidence(w.root, 'ex-vault-01').length, n); };
  const w = finished({}, { files });
  no(w, /no plan has a requirement vault\/FR-9/, 'vault/FR-9');
  no(w, /no plan has a requirement none\/FR-1/, 'none/FR-1');
  no(w, /item ex-vault-01 belongs to the initiative vault/, 'other/FR-1');
  no(w, /story vault-01 has no criterion 4/, 'vault/FR-2', '1,4');
  no(w, /made, or taken back, by the Product Manager or the Delivery Manager/, 'vault/FR-2', '1', { role: 'builder' });
  const silent = evidence(w, 'product-manager', 'tie', 'ex-vault-01', '--requirement', 'vault/FR-2', '--criterion', '1');
  assert.deepEqual([silent.code, /tie needs --reason/.test(silent.out)], [2, true]);
  for (const [requirement, criterion] of [['FR-2', '1'], ['vault/FR-2', 'one'], ['vault/FR-2', '']]) assert.equal(tie(w, requirement, criterion).code, 2);
  for (const [why, criteria, more] of [[/criterion 1 carries another id/, ['`FR-1` — a player sees it.']], [/criterion 1 carries another id/, ['A player sees what FR-1 asks.']], [/criterion 1 of story vault-01 says that FR-2 is not built there/, ['FR-2 is not built here.']], [/criterion 2 of story vault-01 says that FR-2 is not built there/, ['A player sees it.', 'FR-2 is not built here.']], [/story vault-01 says that FR-2 is out of its scope/, ['A player sees it.'], '\n## Out of scope\n\n- FR-2, the sorting\n']]) no(finished({ criteria, more }), why, 'vault/FR-2');
  const open = finished(); open.mem.beads.get('ex-vault-01').status = 'in_progress';
  no(open, /item ex-vault-01 is not finished/, 'vault/FR-2');
  const gone = finished(); fs.rmSync(G.evidenceFile(gone.root, 'ex-vault-01'));
  assert.match(tie(gone, 'vault/FR-2').out, /nothing is added to the evidence of ex-vault-01: .*Do it on the machine that holds the file/);
  assert.ok(!fs.existsSync(G.evidenceFile(gone.root, 'ex-vault-01')));
  // a verified label with no evidence gets no recorded head from a tie, which other machines would take for the check
  const bare = world({ stories: { 'vault-01': story('vault-01', '[FR-1]') }, items: [item('vault-01', ...DONE, 'verified')] }); bare.mem.beads.get('ex-vault-01').status = 'closed';
  no(bare, /labelled verified and has no evidence/, 'vault/FR-2');
});

test('trace: a forged tie counts for nothing, and says why', () => {
  const never = (w, why, key = 'vault/FR-2') => { assert.equal(req(w, key).answer, 'no story names it', String(why)); assert.match(unread(w), why); };
  const good = finished(); forge(good, {}); assert.equal(answers(good)['FR-2'], 'proven', 'what the forgeries below differ from');
  // written in a story: in its body, in its frontmatter, or as a covers line
  for (const over of [{ more: '\nTie: vault/FR-2 = 1\n' }, { field: 'requirements: [FR-1]\ntie: [vault/FR-2=1]\n' }]) assert.equal(answers(finished(over))['FR-2'], 'no story names it');
  // a line put into the file by hand, with a chain that fits and no recorded head
  const hand = finished();
  G.appendEvidence(hand.root, 'ex-vault-01', { type: 'tie', requirement: 'vault/FR-2', criteria: [{ n: 1, hash: 'x' }], by: 'product-manager', actor: 'dev@pc/product-manager', at: WHEN });
  never(hand, /item ex-vault-01: its evidence file is not as evidence\.js wrote it \(.*\), so no tie in it counts/);
  assert.equal(answers(hand)['FR-1'], 'live');
  // who made it
  for (const row of [{ by: 'builder', actor: 'dev@pc/builder-1' }, { by: 'product-manager', actor: 'dev@pc/builder-1' }, { by: undefined, actor: undefined }, { actor: '' }]) { const w = finished(); forge(w, row); never(w, /who made it is not known to be the Product Manager or the Delivery Manager/); }
  // words of a criterion or of the plan that are not those it was made on
  for (const [row, why] of [[{ criteria: [{ n: 1, hash: 'x' }] }, /criterion 1 of story vault-01 has other words since/], [{ criteria: [{ n: 1 }] }, /has other words since/], [{ words: undefined }, /the plan has other words for FR-2 since/], [{ criteria: 'all' }, /it names no criterion/], [{ reason: null }, /it gives no reason/], [{ criteria: [{ n: 3, hash: 'x' }] }, /has no criterion 3/]]) { const w = finished(); forge(w, row); never(w, why); }
  const plans = finished(); assert.equal(tie(plans, 'vault/FR-2').code, 0);
  put(plans.root, '.delivery/initiatives/vault/prd.md', plan(['FR-2', 'A player lends a collection']));
  never(plans, /the plan has other words for FR-2 since/);
  // an item of another initiative, one that is open again, one that is cut, and one that only checks another
  const files = { '.delivery/initiatives/other/prd.md': PLAN };
  const other = finished({}, { files }); forge(other, { requirement: 'other/FR-2' });
  never(other, /tied it to other\/FR-2, and item ex-vault-01 belongs to the initiative vault/, 'other/FR-2');
  for (const [act, why] of [[(b) => { b.status = 'open'; }, /item ex-vault-01 is not finished/], [(b) => { b.labels.push('state-cut'); }, /item ex-vault-01 is cut/], [(b) => { b.metadata.reality_check_for = 'ex-2'; }, /is only the check of another/]]) { const w = finished(); forge(w, {}); act(w.mem.beads.get('ex-vault-01')); never(w, why); }
  // the evidence of one item under the name of another
  const copy = checked({ stories: { 'vault-01': story('vault-01', '[FR-1]'), 'vault-02': story('vault-02', '[]') }, items: [item('vault-01', ...DONE), item('vault-02', ...DONE)] });
  forge(copy, {});
  assert.equal(evidence(copy, 'product-manager', 'untie', 'ex-vault-01', '--requirement', 'vault/FR-2', '--reason', 'x').code, 0);
  const b2 = copy.mem.beads.get('ex-vault-02');
  fs.writeFileSync(G.evidenceFile(copy.root, 'ex-vault-02'), `${fs.readFileSync(G.evidenceFile(copy.root, 'ex-vault-01'), 'utf8').split('\n').slice(0, 2).join('\n')}\n`);
  b2.status = 'closed';
  never(copy, /item ex-vault-02: its evidence file is not as evidence\.js wrote it/);
  b2.metadata.evidence_head = G.readEvidenceChecked(copy.root, 'ex-vault-02').head;
  never(copy, /tied it to vault\/FR-2, and it was written for item ex-vault-01/);
  // one that does not hold is a doubt on what other work proves
  const w = checked({ stories: { 'vault-01': story('vault-01', '[FR-1, FR-2]') } }); forge(w, { words: 'x' });
  assert.equal(req(w, 'vault/FR-2').answer, 'in part');
  assert.match(lines(w), /not proven while: a tie to item ex-vault-01 is not counted: the plan has other words for FR-2 since/);
});

test('trace: the merge recorded on an item counts where its state label was taken off', () => {
  const w = world({ stories: { 'vault-01': story('vault-01', '[FR-1]') }, items: [item('vault-01', 'merged', 'deployed')] });
  const b = w.mem.beads.get('ex-vault-01');
  b.labels = b.labels.filter((l) => !l.startsWith('state-'));
  Object.assign(b.metadata, { merged_pr: '12', merged_at: '2026-10-09T08:00:00Z', deployed_sha: 'abcdef1', deployed_at: '2026-10-11T08:00:00Z' });
  const live = () => req(w, 'vault/FR-1');
  assert.equal(live().answer, 'live');
  assert.match(live().missing, /is live and not marked checked/);
  assert.doesNotMatch(live().missing, /no merge recorded/);
  // merged again after that deploy: merged, and not called live
  b.metadata.merged_at = '2026-10-12T08:00:00Z';
  assert.equal(live().answer, 'merged');
  assert.match(live().missing, /is merged and has no deploy of that merge recorded/);
  // no time of a merge is no record of one
  delete b.metadata.merged_at;
  assert.match(live().missing, /names pull request 12 and has no merge recorded/);
});

test('trace: live by its records where only the deployed label was taken off', () => {
  const w = world({ stories: { 'vault-01': story('vault-01', '[FR-1]') }, items: [item('vault-01', 'merged', 'deployed')] });
  const b = w.mem.beads.get('ex-vault-01');
  b.labels = b.labels.filter((l) => l !== 'state-deployed');
  Object.assign(b.metadata, { merged_pr: '12', merged_at: '2026-10-09T08:00:00Z', deployed_sha: 'abcdef1', deployed_at: '2026-10-11T08:00:00Z' });
  assert.equal(req(w, 'vault/FR-1').answer, 'live');
  assert.doesNotMatch(req(w, 'vault/FR-1').missing, /no deploy/);
  b.metadata.merged_at = '2026-10-12T08:00:00Z';
  assert.equal(req(w, 'vault/FR-1').answer, 'merged');
});

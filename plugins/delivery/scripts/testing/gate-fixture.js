// scripts/testing/gate-fixture.js — a project with one Vault story, its surface and an in-memory bd,
// for the gate tests. Never used in production.
const fs = require('fs');
const os = require('os');
const path = require('path');

const SURFACES = {
  owner_record: 'dec-chief-of-staff-12',
  surfaces: [
    { id: 'S1', host: 'chatgpt.com', app: 'ChatGPT web', mode: 'plain chat', install_artifact: 'connector from the shipped plugin', scriptable: false, size_budgets: { tool_list_max: 20 } },
    { id: 'S2', host: 'chatgpt.com', app: 'ChatGPT web', mode: 'codex', install_artifact: 'connector from the shipped plugin', scriptable: true, size_budgets: { tool_list_max: 20 } },
  ],
};

// vault-0n9.3, the chat-drop import (#478), written the way the ready gate asks
const STORY = `---
id: vault-0n9-3
title: Import a collection by dropping a CSV in the chat
phase: 1
surface: S1
epic: collection
size: M
---

## Owner's ask

> "drop the CSV in the chat" (dec-chief-of-staff-12)

## Goal

A player imports their collection without leaving the chat.

## Acceptance criteria

1. A player in ChatGPT plain chat drops a collection CSV and sees the import summary with the card count.
   - Probe: the chat shows the summary and the server log shows the file argument; where: S1; by: reality-check
2. A player who drops a CSV with an unknown column sees which column was skipped.
   - Probe: the chat names the skipped column; where: S1; by: reality-check

## Measurement plan

| Criterion | Signal | Threshold | Where | When | Who |
| :-- | :-- | :-- | :-- | :-- | :-- |
| 1 | server logs the file argument and client surface per call | 1 of 1 runs receives the file | S1 | pre-merge on preview | delivery-lead |

## Shippable unit

After this story a player can bring their whole collection into the chat and ask about it.
`;

// checkScript: the story bead's reality-check script is planned, as materialise plans it; false leaves
// it unplanned, so the ready and deploy gates refuse
function makeProject({ story = STORY, surfaces = SURFACES, file = 'vault-0n9-3.md', checkScript = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gates-'));
  fs.mkdirSync(path.join(root, '.delivery', 'team'), { recursive: true });
  for (const f of ['team.json', 'hosts.json']) fs.copyFileSync(path.join(__dirname, 'manifest', f), path.join(root, '.delivery', 'team', f));
  fs.mkdirSync(path.join(root, '.delivery', 'initiatives', 'vault'), { recursive: true });
  if (surfaces) fs.writeFileSync(path.join(root, '.delivery', 'initiatives', 'vault', 'surface.json'), JSON.stringify(surfaces));
  fs.mkdirSync(path.join(root, '.delivery', 'stories'), { recursive: true });
  fs.writeFileSync(path.join(root, '.delivery', 'stories', file), story);
  if (checkScript) planCheck(root, storyBead({ metadata: { story_file: file } }));
  return root;
}

// the bead's reality-check script, written as materialise writes it; nothing when no criterion needs one
function planCheck(root, bead) {
  const G = require('../lib/gates.js');
  const { gateInputs } = require('../lib/gate-context.js');
  const inp = gateInputs(root, bead, {});
  if (G.checkScriptGap(inp.story, inp.surface, inp.checkScript).length) require('../reality-check.js').writeScript(root, bead, inp, { at: '2026-10-13T08:00:00Z', by: 'delivery-lead' });
}

// why a story is worth doing now (lib/compounding.js): one never made ready is not claimed without it
const ANSWERS = { draws_on: 'nothing: the first of its kind', leaves_behind: 'one-off: a player brings a whole collection', reaches: 'the import summary' };
function storyBead(over = {}) {
  return { id: 'ex-vault-0n9-3', title: 'Import a collection', status: 'in_progress', assignee: 'dev@pc/builder-1', parent: 'ex-vault-ph1', labels: ['roadmap', 'phase-1', 'story'],
    ...over, metadata: { roadmap_ref: 'vault/roadmap.md@abc1234 phase 1', story_file: 'vault-0n9-3.md', surface: 'S1', area: 'collection', answers: ANSWERS, ...(over.metadata || {}) } };
}

// Puts the bead in each state the way the plugin's tools do: the label and the record behind it (the pull
// request and its commit, the deployed sha). A label alone is no state (lib/gates.js stateOf). `proven` is what
// lib/bd.js reads from the evidence file, so a test over the real store writes the rows as well.
function shipped(bead, ...states) {
  bead.labels = [...new Set([...(bead.labels || []), ...states.map((s) => `state-${s}`)])];
  const has = (s) => bead.labels.includes(`state-${s}`);
  const m = bead.metadata = { ...(bead.metadata || {}) };
  if (has('merged') && !m.merged_sha) Object.assign(m, { merged_pr: m.merged_pr || '1', merged_sha: 'd478aa11' });
  if ((has('deployed') || has('verified')) && !m.deployed_sha) m.deployed_sha = 'd478aa11';
  if (has('verified')) bead.proven = true;
  return bead;
}

// show / update / list over an object of beads, the shape scripts/lib/bd.js returns
function memBd(list) {
  const beads = new Map(list.map((b) => [b.id, JSON.parse(JSON.stringify(b))]));
  return {
    beads,
    show: (id) => (beads.has(id) ? JSON.parse(JSON.stringify(beads.get(id))) : null),
    list: ({ label } = {}) => [...beads.values()].filter((b) => !label || (b.labels || []).includes(label)).map((b) => JSON.parse(JSON.stringify(b))),
    create: ({ id, title, parent, labels = [], metadata = {} }) => { beads.set(id, { id, title, parent: parent || null, status: 'open', labels, metadata }); return id; },
    update: (id, { addLabels = [], removeLabels = [], metadata, unsetMetadata = [] } = {}) => {
      const b = beads.get(id);
      b.labels = [...new Set([...(b.labels || []).filter((l) => !removeLabels.includes(l)), ...addLabels])];
      if (metadata) b.metadata = { ...b.metadata, ...JSON.parse(JSON.stringify(metadata)) }; // merged, as bd does
      for (const k of unsetMetadata) delete (b.metadata || {})[k];
    },
  };
}

// Append an evidence row the way evidence.js does: the row, then the chain head in the bead.
function addRow(root, bd, id, row) {
  const G = require('../lib/gates.js');
  const full = G.appendEvidence(root, id, row);
  const b = bd.beads.get(id);
  b.metadata = { ...(b.metadata || {}), evidence_head: full.head };
  return full;
}

// verifyRecord for tests: the listed ids are owner decisions resting on the owner's own words
const ownerVerify = (...ids) => (root, id) => (ids.includes(id)
  ? { ok: true, chain: [{ kind: 'decision', scope: { beads: [], labels: [] } }, { kind: 'input', source: 'human', text: '' }], notes: [] }
  : { ok: false, error: 'not found' });

// a verifier whose record `id` holds the owner saying `text`
const ownerSaid = (id, text) => (root, asked) => (asked === id
  ? { ok: true, chain: [{ kind: 'decision', scope: { beads: [], labels: [] }, quote: text }, { kind: 'input', source: 'human', text }], notes: [] }
  : { ok: false, error: 'not found' });

module.exports = { SURFACES, STORY, ANSWERS, makeProject, planCheck, storyBead, shipped, memBd, addRow, ownerVerify, ownerSaid };

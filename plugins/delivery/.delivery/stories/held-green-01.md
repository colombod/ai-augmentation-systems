---
id: held-green-01
title: An approved held regression merges green
status: ready
epic: feature-trail-record
supersedes: []
superseded_by: []
superseded_reason:
phase: Release 1
requirements: []
depends_on: [own-transcript-01]
size: S
---

# An approved held regression merges green

## Goal

After an approved regression merged with red CI, main would keep the failing test, and every later pull
request would fail CI for a regression it does not hold. The owner answered "ship it" to requiring the
same pull request to update that test, and removing the red CI allowance of 0.55.0.

## Acceptance criteria

1. Red CI is refused whatever a review says: `--ci-held` is gone.
2. Before the approval the merge check shows the hold and the sentence, with red CI too.
3. After the approval it asks for the broken tests to be updated in the pull request, and merges only with
   CI green and every owed check recorded passing.
4. A held row without the owner's approval holds the pull request even when its check passes.
5. A row naming a pull request, `<feature> (PR <n>)`, holds that one alone; a row naming none holds any
   that affects the feature.
6. Where the stories cannot be read, the merge check refuses.

## Files and modules

| Path | What to do |
| :-- | :-- |
| `plugins/delivery/scripts/merge-gate.js` | modify |
| `plugins/delivery/scripts/review.js` | modify |
| `plugins/delivery/scripts/lib/held.js` | modify: the failing-run helper goes; a row may name its pull request |
| `plugins/delivery/agents/pr-reviewer.md` | modify |
| `plugins/delivery/roles/delivery-lead.md` | modify |
| `plugins/delivery/scripts/merge-gate.test.js` | modify |

## Impact decisions

| Feature | Decision | Relation | Evidence |
| :-- | :-- | :-- | :-- |
| independent-review | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| standing-team-runtime | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:agent:pr-reviewer | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:role:delivery-lead | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:role:builder, delivery:role:chief-of-staff, delivery:role:staffing, delivery:role:progress-observer, delivery:role:host-manager, delivery:team, delivery:start | accept | extends | reached only through plugins/delivery/roles/delivery-lead.md:36, which they do not run; covered by scripts/merge-gate.test.js |

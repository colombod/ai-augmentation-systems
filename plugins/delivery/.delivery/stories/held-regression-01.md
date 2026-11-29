---
id: held-regression-01
title: A regression that cannot be fixed ships only with the owner's very explicit approval
status: ready
epic: feature-trail-record
supersedes: []
superseded_by: []
superseded_reason:
phase: Release 1
requirements: []
depends_on: [feature-checks-01]
size: S
---

# A regression that cannot be fixed ships only with the owner's very explicit approval

## Goal

The owner's words (2026-11-27): "that needs a deepr discussion and then udnerstaind if worth proceed and
see how much that would imapct changes across teh product and why is no shippable, what is teh blocker,
and if the blocker can be worked iwth or aronf, this needs very explicit approavl".

## Acceptance criteria

1. A pull request whose affected check is not recorded passing is refused; the story may hold it in a
   `## Held regressions` row.
2. A row lacking the blocker, why it is not shippable, the impact across the product, or a way with or
   around it, is refused naming what is missing.
3. A complete row without approval is refused with those facts, for the discussion with the owner.
4. It merges only with the owner's record holding a message of theirs that is the sentence "I approve
   shipping the <feature> regression in PR <n>" and nothing else, and the merge check says it ships a
   known regression.

## Files and modules

| Path | What to do |
| :-- | :-- |
| `plugins/delivery/scripts/lib/held.js` | create |
| `plugins/delivery/scripts/merge-gate.js` | modify |
| `plugins/delivery/agents/pr-reviewer.md` | modify |
| `plugins/delivery/roles/builder.md` | modify |
| `plugins/delivery/roles/delivery-lead.md` | modify |
| `plugins/delivery/scripts/review.js` | modify: the reviewer brief |
| `plugins/delivery/scripts/merge-gate.test.js` | modify |

## Impact decisions

| Feature | Decision | Relation | Evidence |
| :-- | :-- | :-- | :-- |
| standing-team-runtime | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:role:delivery-lead | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:role:builder | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| independent-review | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:agent:pr-reviewer | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:role:staffing, delivery:team, delivery:role:progress-observer, delivery:start, delivery:role:chief-of-staff, delivery:role:host-manager | accept | none | plugins/delivery/roles/delivery-lead.md:36 and plugins/delivery/roles/builder.md:27 hold the changed instructions; these reach those files and follow none of them |

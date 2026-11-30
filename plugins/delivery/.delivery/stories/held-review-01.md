---
id: held-review-01
title: The reviewer can pass a held regression's suite failure, and no other
status: ready
epic: feature-trail-record
supersedes: []
superseded_by: []
superseded_reason:
phase: Release 1
requirements: []
depends_on: [lead-product-01]
size: XS
---

# The reviewer can pass a held regression's suite failure, and no other

## Goal

The second trial (2026-11-29) showed a held regression never reaches the owner: it fails the suite, and
the reviewer passes only a green suite. The owner answered "Ship it" to fixing it.

## Acceptance criteria

1. The reviewer's instructions and the review request let a pass carry a held suite failure only when
   the same test fails in the held feature's own check output and the row's Blocker explains it; any
   failure that is neither that nor on the base branch is `changes`.
2. The held feature stays out of `--checked`, so the merge check still waits for the owner's approval.

## Files and modules

| Path | What to do |
| :-- | :-- |
| `plugins/delivery/agents/pr-reviewer.md` | modify |
| `plugins/delivery/scripts/review.js` | modify: the reviewer brief |
| `plugins/delivery/scripts/merge-gate.test.js` | modify |

## Impact decisions

| Feature | Decision | Relation | Evidence |
| :-- | :-- | :-- | :-- |
| independent-review | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:agent:pr-reviewer | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| standing-team-runtime | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:role:builder, delivery:role:chief-of-staff, delivery:role:delivery-lead, delivery:team, delivery:start | accept | extends | reached only through the reviewer brief at plugins/delivery/scripts/review.js:108, which they relay unchanged; covered by scripts/merge-gate.test.js |

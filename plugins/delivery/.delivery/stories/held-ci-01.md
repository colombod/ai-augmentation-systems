---
id: held-ci-01
title: Red CI passes only as an approved held regression's own
status: ready
epic: feature-trail-record
supersedes: []
superseded_by: []
superseded_reason:
phase: Release 1
requirements: []
depends_on: [held-review-01]
size: S
---

# Red CI passes only as an approved held regression's own

## Goal

Where CI runs the broken test, the merge check refused a held regression as red CI before it looked at
the hold, so it could neither ask the owner nor merge on their approval. The owner answered "Ship it" to
letting red CI through only where the reviewer records that every CI failure belongs to the held
regression and the owner's approval verifies.

## Acceptance criteria

1. A passing review records `--ci-held <ids>` only where gh shows finished, failing CI on that head, and
   the record is bound to those failing runs.
2. With red CI the merge check goes on only when every failing run is one of those and no check is still
   running; each named feature must be a held regression the owner approved for that pull request.
3. Before the approval the merge check shows the hold and the approval sentence, not "CI is red".
4. Anything else stays "CI is red".

## Files and modules

| Path | What to do |
| :-- | :-- |
| `plugins/delivery/scripts/merge-gate.js` | modify |
| `plugins/delivery/scripts/review.js` | modify |
| `plugins/delivery/scripts/lib/held.js` | modify: the failing runs |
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

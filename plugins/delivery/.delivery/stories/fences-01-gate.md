---
id: fences-01
title: A feature with no check is fenced before work that affects it is ready or merged
status: ready
epic: feature-trail-record
supersedes: []
superseded_by: []
superseded_reason:
phase: Release 1
requirements: []
depends_on: [feature-checks-01]
size: M
---

# A feature with no check is fenced before work that affects it is ready or merged

## Goal

The owner's words (2026-11-27): "this when we need to then first create fences, maybe includign work for
covering that gap or plan for anti corruption layer appraoche to start bein able to get new things in wit
hthe right shape withotu rewiriting or piling up work that wasnt there to be done yet", and "not jsut at
merge, this is soemthign we want to capture ealry on and before merge is the acceptance".

## Acceptance criteria

1. `ready.js` blocks a story that affects a feature with no check unless a `## Fences` row names the
   check it adds and what it covers, or cites the owner's verified record.
2. The merge gate refuses a pull request that leaves an affected feature with no check, unless the
   story cites the owner's verified record.
3. A product that declares no feature behaves as before.
4. The merge gate refuses code that no feature claims, and a waiver counts only when the owner's words
   name what it waives.

## Files and modules

| Path | What to do |
| :-- | :-- |
| `plugins/delivery/scripts/lib/impact-decisions.js` | modify |
| `plugins/delivery/scripts/ready.js` | modify |
| `plugins/delivery/scripts/merge-gate.js` | modify |
| `plugins/delivery/scripts/lib/feature-checks.js` | modify |
| `plugins/delivery/scripts/review-run.js` | modify: a comment that claimed a boundary |
| `plugins/delivery/skills/stories/SKILL.md` | modify |
| `plugins/delivery/skills/map/SKILL.md` | modify |
| `plugins/delivery/.delivery/features.json` | modify: the fences this change owes |
| `plugins/delivery/scripts/gates-cli.test.js` | modify |
| `plugins/delivery/scripts/merge-gate.test.js` | modify |
| `plugins/delivery/scripts/impact-decisions.test.js` | modify |
| `plugins/delivery/roles/builder.md` | modify: add the fenced checks in the pull request |
| `plugins/delivery/scripts/testing/gate-fixture.js` | modify: a record with the owner's words |

## Owner decision on the large impact

Asked on 2026-11-29, with "The change affects 5/8 live features" and "Take on all the work, or prune first?"
(recommended: take it on), together with a second question about the review sandbox, the owner answered,
verbatim:

"yes to both"

The change was built before that question was asked, and before its impact was checked.

## Fences

| Feature | Check | Covers |
| :-- | :-- | :-- |
| plan-an-intent | `node plugins/delivery/scripts/testing/run-tests.js --test-name-pattern '^ready.js|^impact: '` | what readiness says and blocks for a story |
| run-a-sprint | `node plugins/delivery/scripts/testing/run-tests.js --test-name-pattern 'ready.js --sprint|^impact: a sprint'` | what the sprint declaration summary says |
| independent-review | `node plugins/delivery/scripts/testing/run-tests.js --test-name-pattern '^review-run'` | what the reviewer's runner runs and reports |
| standing-team-runtime | `node plugins/delivery/scripts/testing/run-tests.js --test-name-pattern '^merge-gate|merge is refused|^R-32'` | what the merge gate refuses and warns |

## Impact decisions

| Feature | Decision | Relation | Evidence |
| :-- | :-- | :-- | :-- |
| plan-an-intent | guard | extends | plugins/delivery/scripts/gates-cli.test.js |
| delivery:stories | guard | extends | plugins/delivery/scripts/gates-cli.test.js |
| run-a-sprint | guard | extends | plugins/delivery/scripts/impact-decisions.test.js |
| delivery:sprint | guard | extends | plugins/delivery/scripts/impact-decisions.test.js |
| feature-map | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:map | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| standing-team-runtime | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:role:delivery-lead | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| independent-review | guard | extends | plugins/delivery/scripts/review-run.test.js |
| delivery:agent:pr-reviewer | guard | extends | plugins/delivery/scripts/review-run.test.js |
| ci:delivery-tests, delivery:role:builder, delivery:role:chief-of-staff, delivery:role:reality-checker, delivery:start, delivery:team | accept | none | plugins/delivery/scripts/ready.js:1 and plugins/delivery/skills/stories/SKILL.md:94 hold the change; these roles and workflows run the same commands, whose new refusals are guarded above |

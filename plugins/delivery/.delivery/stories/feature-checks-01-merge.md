---
id: feature-checks-01
title: The checks of affected features must pass before a merge
status: ready
epic: feature-trail-record
supersedes: []
superseded_by: []
superseded_reason:
phase: Release 1
requirements: []
depends_on: [impact-widened-01]
size: M
---

# The checks of affected features must pass before a merge

## Goal

The owner's words (2026-11-27): "the other feature impacted by new work must be clearly tested for any
regression", and "before merge is the acceptance".

## Acceptance criteria

1. A declared feature may name a `check` command in `.delivery/features.json`. `review-run.js test` runs
   the check of every feature the head affects and reports each pass or fail, and the affected features
   without one; a failed check fails the run.
2. The merge gate refuses a pull request until its passing review records each affected feature's check;
   where that cannot be told and checks are declared, it refuses.
3. The check the base declares is the one required, so a change cannot weaken or drop its own.
4. A product that declares no check behaves as before.
5. Every check is required when the change edits a register or has a file no feature accounts for, a
   check added to the base since the branch point counts. (Corrected 2026-11-29: this also claimed no code
   of the head can steer the step that chooses the checks. That is false: the test seal isolates /tmp and
   processes only, and an earlier run can write anywhere its user can.)

## Files and modules

| Path | What to do |
| :-- | :-- |
| `plugins/delivery/scripts/lib/feature-checks.js` | create |
| `plugins/delivery/scripts/review-run.js` | modify: run the checks after the tests |
| `plugins/delivery/scripts/review.js` | modify: record the checked features |
| `plugins/delivery/scripts/merge-gate.js` | modify: refuse without them |
| `plugins/delivery/agents/pr-reviewer.md` | modify |
| `plugins/delivery/roles/delivery-lead.md` | modify |
| `plugins/delivery/skills/map/SKILL.md` | modify: how to declare a check |
| `plugins/delivery/.delivery/features.json` | modify: a first check, for feature-map |
| `plugins/delivery/scripts/merge-gate.test.js` | modify |
| `plugins/delivery/scripts/review-run.test.js` | modify |
| `plugins/delivery/scripts/role-scope.test.js` | modify |

## Impact decisions

| Feature | Decision | Relation | Evidence |
| :-- | :-- | :-- | :-- |
| standing-team-runtime | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:role:delivery-lead | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| independent-review | guard | extends | plugins/delivery/scripts/review-run.test.js |
| delivery:agent:pr-reviewer | guard | extends | plugins/delivery/scripts/review-run.test.js |
| feature-map | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:map | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:role:builder, delivery:role:chief-of-staff, ci:delivery-tests, delivery:role:reality-checker, delivery:role:staffing, delivery:start, delivery:team, delivery:role:progress-observer, delivery:role:host-manager | accept | none | plugins/delivery/scripts/merge-gate.js:43 and plugins/delivery/scripts/review.js:197: these roles and workflows neither merge, review nor run these commands differently |

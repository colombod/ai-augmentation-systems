---
id: own-transcript-01
title: The owner's words are read from the session's own transcript, without hooks
status: ready
epic: feature-trail-record
supersedes: []
superseded_by: []
superseded_reason:
phase: Release 1
requirements: []
depends_on: [held-ci-01]
size: S
---

# The owner's words are read from the session's own transcript, without hooks

## Goal

The third trial reached the hold and the owner could not approve it: only a hook registered a role
session's transcript, and 0.44.0 registers none. The owner answered "Ship it" to taking on the fix,
which reaches 8/8 features.

## Acceptance criteria

1. `operator.js` finds the session's own transcript from `CLAUDE_CODE_SESSION_ID`; no hook is added.
2. `pending` reads it before listing, and says when it could not.
3. A registration left by an earlier session is never read beside a session id.
4. Each affected feature has a check.

## Files and modules

| Path | What to do |
| :-- | :-- |
| `plugins/delivery/scripts/lib/transcript.js` | modify |
| `plugins/delivery/scripts/operator.js` | modify |
| `plugins/delivery/scripts/operator.test.js` | modify |
| `plugins/delivery/scripts/testing/role-env.js` | modify: tests never read the running session |
| `plugins/delivery/docs/quickstart.md` | modify |
| `plugins/delivery/docs/reference.md` | modify |
| `plugins/delivery/skills/decision/SKILL.md` | modify |
| `plugins/delivery/.delivery/features.json` | modify: checks for the three features without one |

## Fences

| Feature | Check | What it covers |
| :-- | :-- | :-- |
| verified-shipping | `--test-name-pattern '^evidence.js'` | evidence rows and waivers that cite the owner's records |
| decision-record | `--test-name-pattern '^decision-record: \|^record syncs first\|^sync prints added'` | finding the session's transcript, capturing and recording the owner's words |
| beads-work-queue | `--test-name-pattern '^applyPlan \|^CLI materialises\|^reconcile \|^loadInputs '` | turning stories into the queue |

## Impact decisions

| Feature | Decision | Relation | Evidence |
| :-- | :-- | :-- | :-- |
| decision-record | guard | extends | plugins/delivery/scripts/operator.test.js |
| verified-shipping | guard | extends | plugins/delivery/scripts/operator.test.js |
| beads-work-queue | guard | extends | plugins/delivery/scripts/operator.test.js |
| plan-an-intent, run-a-sprint, feature-map, independent-review, standing-team-runtime | accept | extends | reached through plugins/delivery/scripts/operator.js, which calls them as before (plugins/delivery/scripts/operator.js:262 changes only how the transcript is found); their own checks run unchanged |
| delivery:decision, delivery:role:chief-of-staff, delivery:role:delivery-lead, delivery:role:product-manager, delivery:start, ci:delivery-tests, delivery:role:reality-checker, delivery:agent:pr-reviewer, delivery:materialise, delivery:sprint-review, delivery:status, delivery:team, delivery:roadmap, delivery:role:builder, delivery:role:host-manager, delivery:role:progress-observer, delivery:role:staffing, delivery:sprint, delivery:stories, delivery:architecture, delivery:realign, delivery:role:spike-researcher | accept | extends | reached through plugins/delivery/scripts/operator.js, whose commands are unchanged except that pending reads first (plugins/delivery/scripts/operator.js:262); covered by scripts/operator.test.js |

---
id: sprint-impact-01
title: The owner is asked about impact once, when the sprint is declared
status: ready
epic: feature-trail-record
supersedes: []
superseded_by: []
superseded_reason:
phase: Release 1
requirements: []
depends_on: [impact-share-01]
size: S
---

# The owner is asked about impact once, when the sprint is declared

## Goal

The owner's words: "work is handled only once sprint is in place and goals can be worked against in full
autonomy under the current approval level" (2026-11-23), and "ship it" (2026-11-29) to asking about
large impact once per sprint, at declaration.

## Acceptance criteria

1. `ready.js --sprint <files>` prints each story's share of live features, the sprint's altogether, the
   stories at 50% or more to decide, and the ones whose share is not known.
2. The sprint skill puts that to the owner once and records the answer before declaring.
3. Readiness and merge warnings no longer tell anyone to stop for a share alone; a regression that
   cannot be fixed still needs the owner's very explicit approval.

## Files and modules

| Path | What to do |
| :-- | :-- |
| `plugins/delivery/scripts/lib/impact-decisions.js` | modify: the sprint summary and the wording |
| `plugins/delivery/scripts/ready.js` | modify: `--sprint` |
| `plugins/delivery/skills/sprint/SKILL.md` | modify: ask once, record, then declare |
| `plugins/delivery/skills/stories/SKILL.md` | modify: when it is asked |
| `plugins/delivery/roles/delivery-lead.md` | modify: no merge hold for a share alone |
| `plugins/delivery/templates/sprint.md` | modify: where the decision is recorded |
| `plugins/delivery/scripts/impact-decisions.test.js` | modify |
| `plugins/delivery/scripts/gates-cli.test.js` | modify |
| `plugins/delivery/scripts/merge-gate.test.js` | modify |

## Impact decisions

| Feature | Decision | Relation | Evidence |
| :-- | :-- | :-- | :-- |
| plan-an-intent | guard | extends | plugins/delivery/scripts/gates-cli.test.js |
| run-a-sprint | guard | extends | plugins/delivery/scripts/gates-cli.test.js |
| standing-team-runtime | guard | extends | plugins/delivery/scripts/gates-cli.test.js |
| delivery:sprint | guard | extends | plugins/delivery/scripts/gates-cli.test.js |
| delivery:stories | guard | extends | plugins/delivery/scripts/gates-cli.test.js |
| delivery:role:delivery-lead | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:role:staffing, delivery:role:progress-observer, delivery:team, delivery:role:chief-of-staff, delivery:role:host-manager, delivery:start | accept | none | plugins/delivery/roles/delivery-lead.md:36 is the one role instruction changed, and it is the delivery lead's; these reach it only as a file their start or roster names |

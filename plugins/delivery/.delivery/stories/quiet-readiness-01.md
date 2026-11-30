---
id: quiet-readiness-01
title: What a customer sees is asked only of a story with a customer surface
status: ready
epic: feature-trail-record
supersedes: []
superseded_by: []
superseded_reason:
phase: Release 1
requirements: []
depends_on: [brief-held-01]
size: XS
---

# What a customer sees is asked only of a story with a customer surface

## Goal

The first real flow raised eight warnings on a two-line configuration change, five of them about a
customer surface it has none of. The owner answered "Take it" to removing them there, at 4/8 impact, and "Take it" again to the reference sentence, which measures 8/8.

## Acceptance criteria

1. A story and work item that name no surface, in an initiative with no `surface.json`, is not warned by `ready.js` about a missing
   surface, mechanism wording, probe lines, a measurement plan or a shippable unit.
2. A story that names a surface, or whose initiative has a `surface.json`, valid or not, is warned as
   before, and every other readiness finding is unchanged.

## Files and modules

| Path | What to do |
| :-- | :-- |
| `plugins/delivery/scripts/ready.js` | modify |
| `plugins/delivery/scripts/gates-cli.test.js` | modify |
| `plugins/delivery/.claude-plugin/plugin.json` | modify: version |
| `.claude-plugin/marketplace.json` | modify: version |
| `plugins/delivery/docs/reference.md` | modify: the sentence saying whom the ready check asks |

## Impact decisions

| Feature | Decision | Relation | Evidence |
| :-- | :-- | :-- | :-- |
| plan-an-intent | guard | extends | plugins/delivery/scripts/gates-cli.test.js |
| run-a-sprint | guard | extends | plugins/delivery/scripts/gates-cli.test.js |
| independent-review | accept | extends | reached through plugins/delivery/scripts/ready.js:34, which only filters printed readiness findings; its own check runs unchanged |
| standing-team-runtime | guard | extends | plugins/delivery/scripts/gates-cli.test.js |
| delivery:role:delivery-lead, delivery:sprint, delivery:stories, delivery:agent:pr-reviewer, ci:delivery-tests, delivery:role:builder, delivery:role:chief-of-staff, delivery:role:reality-checker, delivery:team, delivery:start | accept | extends | reached through plugins/delivery/scripts/ready.js:34, whose commands and blocking findings are unchanged; covered by scripts/gates-cli.test.js |
| beads-work-queue, decision-record, delivery:roadmap, delivery:role:product-manager, delivery:decision, delivery:materialise, delivery:role:host-manager, delivery:role:progress-observer, delivery:role:staffing, feature-map, verified-shipping, delivery:architecture, delivery:realign, delivery:role:spike-researcher, delivery:sprint-review, delivery:status | accept | extends | reached only through plugins/delivery/docs/reference.md:475, one sentence of documentation; no code of theirs changes |

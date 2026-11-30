---
id: brief-held-01
title: The review request mentions held regressions only when a story holds one
status: ready
epic: feature-trail-record
supersedes: []
superseded_by: []
superseded_reason:
phase: Release 1
requirements: []
depends_on: [held-green-01]
size: XS
---

# The review request mentions held regressions only when a story holds one

## Goal

The first real flow carried the held-regression rules in a review request where nothing was held. The
owner answered "Ship it" to removing that noise.

## Acceptance criteria

1. With no held row in its stories, the review request says a failed check is `changes` and names no held
   regression.
2. With a held row, or a story that cannot be read, it carries the held rules as before.

## Files and modules

| Path | What to do |
| :-- | :-- |
| `plugins/delivery/scripts/review.js` | modify |
| `plugins/delivery/scripts/merge-gate.test.js` | modify |
| `plugins/delivery/.claude-plugin/plugin.json` | modify: version |
| `.claude-plugin/marketplace.json` | modify: version |

## Impact decisions

| Feature | Decision | Relation | Evidence |
| :-- | :-- | :-- | :-- |
| standing-team-runtime | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:role:builder, delivery:role:chief-of-staff, delivery:role:delivery-lead | accept | extends | reached through plugins/delivery/scripts/review.js:108, whose record and request commands are unchanged but for the brief text; covered by scripts/merge-gate.test.js |

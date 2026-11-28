---
id: catalogue-01
title: Review the feature catalogue to decide what is still worth keeping
status: ready
epic: feature-trail-record
supersedes: []
superseded_by: []
superseded_reason:
phase: Release 1
requirements: []
depends_on: []
size: S
---

# Review the feature catalogue to decide what is still worth keeping

## Goal

The owner's words (2026-11-27): "we need some design decion evey ocen i na while to do a app feature
catalogue review as a separate skill", and features with "no shared code or shared sub feaure are
usually suspicious".

## Acceptance criteria

1. `scripts/catalogue.js` lists every feature with code at a commit: the code only it reaches, what it
   shares and with whom, features tied by name, when it was added and last changed.
2. A feature with no shared code, no sub-feature and no use by name found is listed first, marked
   `NO LINK FOUND`; where its links cannot all be read it is marked `UNCLEAR`, with why.
3. The output says its links come from text patterns and show structure, never use; nothing is deleted.
4. `/delivery:catalogue` takes the candidates to the owner, who decides.

## Files and modules

| Path | What to do |
| :-- | :-- |
| `plugins/delivery/scripts/catalogue.js` | create |
| `plugins/delivery/scripts/catalogue.test.js` | create |
| `plugins/delivery/skills/catalogue/SKILL.md` | create |
| `plugins/delivery/.delivery/features.json` | modify: the new files serve the feature-map feature |
| `plugins/delivery/scripts/role-scope.test.js` | modify: list why the script runs git |

## Impact decisions

| Feature | Decision | Relation | Evidence |
| :-- | :-- | :-- | :-- |
| feature-map | guard | extends | plugins/delivery/scripts/catalogue.test.js |
| delivery:catalogue | guard | extends | plugins/delivery/scripts/catalogue.test.js |

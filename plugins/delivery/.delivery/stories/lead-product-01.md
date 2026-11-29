---
id: lead-product-01
title: The delivery lead's gates read the product, or refuse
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

# The delivery lead's gates read the product, or refuse

## Goal

The end-to-end trial of 2026-11-29 found that in a normally set-up team the delivery lead had no product
checkout, so readiness found no feature and the merge check required no check. The owner answered "ship
it" to fixing it.

## Acceptance criteria

1. `prepare-role.js` gives the delivery lead a detached product checkout at the default branch, and
   `start.js` re-prepares one that has none.
2. The merge check refuses when there is no checkout of the product to read; it never reads the planning
   repository as the product.
3. The merge check brings that detached checkout to the base; a checkout on a branch or with changes is
   left alone.

## Files and modules

| Path | What to do |
| :-- | :-- |
| `plugins/delivery/scripts/prepare-role.js` | modify |
| `plugins/delivery/scripts/start.js` | modify |
| `plugins/delivery/scripts/merge-gate.js` | modify |
| `plugins/delivery/scripts/prepare-role.test.js` | modify |
| `plugins/delivery/scripts/merge-gate.test.js` | modify |
| `plugins/delivery/scripts/review-publish.test.js` | modify |
| `plugins/delivery/scripts/role-scope.test.js` | modify |
| `plugins/delivery/scripts/start.test.js` | modify |
| `plugins/delivery/docs/quickstart.md` | modify: the delivery lead needs the product too |

## Impact decisions

| Feature | Decision | Relation | Evidence |
| :-- | :-- | :-- | :-- |
| standing-team-runtime | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:role:delivery-lead | guard | extends | plugins/delivery/scripts/merge-gate.test.js |
| delivery:start, delivery:team | accept | extends | plugins/delivery/scripts/start.js:795 re-prepares only a delivery lead without a product checkout; covered by scripts/prepare-role.test.js |

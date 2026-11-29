---
id: catalogue-02
title: The reference lists the catalogue review
status: ready
epic: feature-trail-record
supersedes: []
superseded_by: []
superseded_reason:
phase: Release 1
requirements: []
depends_on: [catalogue-01]
size: XS
---

# The reference lists the catalogue review

## Goal

A person reading the reference finds `/delivery:catalogue`.

## Acceptance criteria

1. The skills table in `docs/reference.md` has a `/delivery:catalogue` row that says what it shows and
   that nothing is retired.

## Files and modules

| Path | What to do |
| :-- | :-- |
| `plugins/delivery/docs/reference.md` | modify: add the row |

## Owner decision on the large impact

Told on 2026-11-28 that the row "reaches 8/8 live features and needs your approval", the owner answered
on 2026-11-29, verbatim:

"ok now  then addees the still opne."

## Impact decisions

| Feature | Decision | Relation | Evidence |
| :-- | :-- | :-- | :-- |
| delivery:role:delivery-lead, standing-team-runtime, beads-work-queue, decision-record, delivery:roadmap, delivery:role:chief-of-staff, delivery:role:product-manager, delivery:sprint, delivery:stories, plan-an-intent, run-a-sprint, delivery:decision, delivery:materialise, delivery:role:builder, delivery:role:host-manager, delivery:role:progress-observer, delivery:role:reality-checker, delivery:role:staffing, delivery:start, delivery:team, feature-map, verified-shipping, ci:delivery-tests, delivery:agent:pr-reviewer, delivery:architecture, delivery:realign, delivery:role:spike-researcher, delivery:sprint-review, delivery:status, independent-review | accept | none | plugins/delivery/docs/reference.md:2256 adds one table row of documentation; no code and no instruction a role follows changes |

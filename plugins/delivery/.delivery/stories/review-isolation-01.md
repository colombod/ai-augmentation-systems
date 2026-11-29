---
id: review-isolation-01
title: A pull request's tests cannot change the reviewer's machine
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

# A pull request's tests cannot change the reviewer's machine

## Goal

The owner answered "yes to both" (2026-11-29), the second being: tests of a pull request write only to
their own copy and temporary space, with the home folder hidden; some projects' test tools may then fail
until given access.

## Acceptance criteria

1. In a review test run on Linux, a command can write its checkout and temporary space, and nothing else
   on the host; the checkout's `.git` is read-only.
2. Only the system's program directories, the paths listed and an empty home are present: other files and
   sockets of the host are absent. Only ordinary variables are passed.
3. The owner can give a toolchain read-only paths (`review_read_paths`) and named variables
   (`review_keep_env`).
4. This plugin's own suite passes inside it.

## Files and modules

| Path | What to do |
| :-- | :-- |
| `plugins/delivery/scripts/testing/run-tests.js` | modify: the isolated mounts |
| `plugins/delivery/scripts/review-run.js` | modify: ask for them, drop credentials |
| `plugins/delivery/agents/pr-reviewer.md` | modify |
| `plugins/delivery/scripts/review-run.test.js` | modify |
| `plugins/delivery/scripts/testing/run-tests.test.js` | modify |

## Impact decisions

| Feature | Decision | Relation | Evidence |
| :-- | :-- | :-- | :-- |
| independent-review | guard | extends | plugins/delivery/scripts/review-run.test.js |
| delivery:agent:pr-reviewer | guard | extends | plugins/delivery/scripts/review-run.test.js |
| standing-team-runtime | guard | extends | plugins/delivery/scripts/testing/run-tests.test.js |
| ci:delivery-tests | guard | extends | plugins/delivery/scripts/testing/run-tests.test.js |
| delivery:role:builder, delivery:role:chief-of-staff, delivery:role:delivery-lead, delivery:role:reality-checker, delivery:start, delivery:team | accept | none | plugins/delivery/scripts/testing/run-tests.js:216: the new mounts apply only when the review runner asks; every other run is sealed as before |

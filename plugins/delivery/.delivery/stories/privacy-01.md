---
id: privacy-01
title: Committed delivery data names no person or machine
status: ready
epic: privacy
supersedes: []
superseded_by: []
superseded_reason:
phase: Release 1
requirements: []
depends_on: []
size: M
---

# Committed delivery data names no person or machine

## Owner's ask

> "so, turningthis aroudn, can you make the design adn changes so thaht we hcan have thiugsn committed but the data is not a problem or breach and no home fodlers or other pii info there ?"

> "this means cahngign the plugin and potentailyl have to redact the current check in files AND THEN REWRITE GIT HSITORY which i am fine with" (dec-chief-of-staff-000002)

## Goal

The repository is public and keeps `.delivery/` committed, so what is committed must name no person or
machine.

## Acceptance criteria

1. A home folder path, a personal email address or an access key in a captured message, a decision, a
   review, warning, evidence or invocation row is replaced before it is written.
2. The committed files of this repository hold none, and CI fails on a new one.
3. The history of `main` holds none, in files, commit messages or author addresses.

## Files and modules

| Path | What to do |
| :-- | :-- |
| `plugins/delivery/scripts/lib/pii.js` | create: what is replaced, and the replacement |
| `plugins/delivery/scripts/lib/operator-log.js` | modify |
| `plugins/delivery/scripts/operator.js` | modify |
| `plugins/delivery/scripts/lib/reviews.js` | modify |
| `plugins/delivery/scripts/lib/warnings.js` | modify |
| `plugins/delivery/scripts/lib/gates.js` | modify |
| `plugins/delivery/hooks/scripts/record-invocation.js` | modify |
| `plugins/delivery/scripts/prepare-role.js` | modify: the actor no longer defaults to the login name |
| `plugins/delivery/scripts/start.js` | modify: say that the default host name is the machine's |
| `plugins/delivery/scripts/privacy.test.js` | create: the rules, and the check of the committed files |
| `plugins/delivery/scripts/operator.test.js` | modify |
| `plugins/delivery/scripts/lib/confirmation.js` | modify: a redacted question record still verifies |
| `plugins/delivery/scripts/lib/operator-records.js` | modify: quoting an input captured before |
| `plugins/delivery/scripts/start.test.js` | modify |
| `plugins/attractor/.claude-plugin/plugin.json` | modify: version, its records are redacted |
| `plugins/delivery/scripts/prepare-role.test.js` | modify |
| `plugins/delivery/docs/reference.md` | modify: what is replaced |

## Impact decisions

The owner took on the whole impact (8/8): "this means cahngign the plugin ... which i am fine with".

| Feature | Decision | Relation | Evidence |
| :-- | :-- | :-- | :-- |
| decision-record | guard | extends | plugins/delivery/scripts/privacy.test.js |
| verified-shipping | guard | extends | plugins/delivery/scripts/privacy.test.js |
| standing-team-runtime | guard | extends | plugins/delivery/scripts/privacy.test.js |
| independent-review | guard | extends | plugins/delivery/scripts/privacy.test.js |
| beads-work-queue, feature-map, plan-an-intent, run-a-sprint, delivery:decision, delivery:hook:PostToolUse, delivery:hook:PostToolUseFailure, delivery:role:chief-of-staff, delivery:role:product-manager, delivery:start, delivery:status, delivery:team, ci:delivery-tests, delivery:architecture, delivery:materialise, delivery:realign, delivery:roadmap, delivery:role:builder, delivery:role:delivery-lead, delivery:role:reality-checker, delivery:role:spike-researcher, delivery:sprint, delivery:sprint-review, delivery:stories, delivery:agent:pr-reviewer, delivery:role:host-manager, delivery:role:progress-observer, delivery:role:staffing, delivery:catalogue, delivery:map | accept | extends | reached through the row writers, plugins/delivery/scripts/lib/operator-log.js:225, which change only text that names a person or a key; the sealed suite covers them |

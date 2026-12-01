---
id: docs-public-01
title: The documentation says the repository is public
status: ready
epic: housekeeping
supersedes: []
superseded_by: []
superseded_reason:
phase: Release 1
requirements: []
depends_on: []
size: XS
---

# The documentation says the repository is public

## Goal

The documentation called the repository private while it is public. The owner, 2026-12-01: "theis shoud
lstay public".

## Acceptance criteria

1. No README, AGENTS file or marketplace description calls the repository private.

## Files and modules

| Path | What to do |
| :-- | :-- |
| `plugins/delivery/README.md` | modify |
| `README.md` | modify |
| `AGENTS.md` | modify |
| `.claude-plugin/marketplace.json` | modify: description and version |
| `plugins/delivery/.claude-plugin/plugin.json` | modify: version |

## Impact decisions

| Feature | Decision | Relation | Evidence |
| :-- | :-- | :-- | :-- |
| standing-team-runtime | accept | extends | reached only through plugins/delivery/.claude-plugin/plugin.json:3, the version string |

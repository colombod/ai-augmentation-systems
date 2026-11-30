---
id: version-claim-01
title: A version bump alone runs one feature check, not all of them
status: ready
epic: feature-trail-record
supersedes: []
superseded_by: []
superseded_reason:
phase: Release 1
requirements: []
depends_on: []
size: XS
---

# A version bump alone runs one feature check, not all of them

## Goal

Every plugin change bumps the version in two files no feature claims, so "what they affect is not known"
and every feature check is required, in the review and at the merge check. The owner, 2026-11-30: "let's
go for you recommendation, and let's nto add compelxity over complexity jsut for the sake of it".

## Acceptance criteria

1. A change to only the plugin's two version files owes the standing-team-runtime check and no other.
2. The change is configuration alone: no script changes.

## Files and modules

| Path | What to do |
| :-- | :-- |
| `plugins/delivery/.delivery/features.json` | modify: standing-team-runtime claims the two version files |
| `plugins/delivery/.claude-plugin/plugin.json` | modify: version |
| `.claude-plugin/marketplace.json` | modify: version |

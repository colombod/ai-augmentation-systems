---
description: Review the whole feature catalogue to decide what is still worth keeping. Reads the code to show, for every feature, the code only it reaches, the code and sub-features it shares, when it went in and when it last changed, with the features for which no link was found first. Use every so often, when a change reaches a large share of the product, or when asked what could be pruned.
argument-hint: "[--repo <dir>] [--at <ref>]"
---

# Feature catalogue review

> **Context integrity.** This skill's full text must be in context while you execute
> it. Compaction keeps only a budgeted slice of invoked skills, and a long pipeline
> session exceeds that budget — so if this text was compacted away, or this session
> resumed mid-phase, re-invoke the skill with the Skill tool before acting. A phase
> run from a summary of its skill is how a Narrated artifact happens.

The owner's ask: a periodic design review of every feature, because "feature that have absolutely
no shared code or shared sub feaure are usually suspicious thigns that wnet in for a specific reason
but might no longer qualify as godo thigsn to keep and maintain".

## Run

`node ${CLAUDE_PLUGIN_ROOT}/scripts/catalogue.js` (add `--repo <dir>` for another repository,
`--at <ref>` for another commit, `--json` for the machine-readable answer).

Every number, name, date and link in the review comes from that output. The script reads the code;
you never count, estimate or infer sharing yourself. Where the output cannot answer, say so. Its
links are found by text patterns, not by parsing code: check a candidate's links before you rely on
them, and say that this is how they were found.

## Review

1. Take the features marked `NO LINK FOUND` first, then those marked `UNCLEAR`, then the least
   connected. `NO LINK FOUND` means the checks found nothing, not that nothing exists; for `UNCLEAR`
   the script names what it could not check, so find that out before proposing anything. For each, say what the output
   shows: what only it reaches, why it went in (the commit that added it), when it last changed.
2. Look for evidence of use in the product's own logs. The map shows structure, never use. With no
   logs, say use is unknown; do not read a quiet history as non-use.
3. For a candidate to prune, run `node ${CLAUDE_PLUGIN_ROOT}/scripts/map.js retire --by-capability <id>` for what would
   go with it, the lines to edit, what would break and through which line, and any open plan that changes it. Without a list of capabilities
   (it says so), `map.js retire <feature-id>` answers by file.
4. Put the candidates to the owner once, each with its evidence and a recommendation: keep, prune or
   find out. Pruning is the owner's decision, recorded (`/delivery:decision`), and never automatic.

If the output lists blind spots, name them with any candidate they could touch.

# Role evaluation harness

Runs a role of the plugin as a real headless Claude Code session against a scratch project, then checks
what it did. The loop it serves: change one brief, skill or tool, run again, keep the change only if the
pass rate rises and the cost per pass does not.

## Run

```
node evals/run.js --max-total-usd 3 --models haiku,sonnet                 # all scenarios of the role
node evals/run.js --max-total-usd 1 --scenario stop-order-typed --models haiku
node evals/run.js --max-total-usd 1 --dry-run                             # build fixtures, print commands, call no model
node evals/compare.js <baseline out dir> <new out dir>                    # what flipped, pass rate and cost per pass
```

Flags: `--scenario <id>` (repeatable), `--role` (default chief-of-staff; also delivery-lead, builder, reality-checker, product-manager), `--models` (default sonnet),
`--budget-usd-per-run` (default 0.75), `--max-total-usd` (required), `--out <dir>` (default
`evals/out/<timestamp>`), `--dry-run`, `--keep` (keep scratch directories), `--judge` (run the optional
judge checks), `--claude-config-dir`, `--claude-bin`, `--scratch`.

Output in the out directory: `results.json`, `results.md` (scenario by tier table, cost, tokens, turns,
pass rate and cost per pass per tier, failed checks), and per run `turn-N.jsonl` (the raw stream) and
`run.json` (tool calls, replies, state, check results).

## What a run does

1. Builds a scratch world under the scratch directory (default: inside the out directory): a git project
   with the team manifest, the role folders written by `scripts/prepare-role.js`, a fake bead store, a fake
   `gh` store, and a scratch home directory.
2. Puts stand-ins first on the session's PATH: `systemctl`, `systemd-run`, `gh`, `claude` (also
   `DELIVERY_CLAUDE_BIN`), `bd`, and `loginctl`, `crontab` and `launchctl`, which refuse every call (non-zero exit).
   Each call is appended to a log; `systemctl` reads say "not running", changes
   do nothing, nested `claude` answers `agents --json` from the fixture's live list and runs nothing, `gh`
   and `bd` are the plugin's own test fakes. Fake live sessions are idle processes this runner starts, so a
   stop order can only signal those.
3. Runs each turn as `claude -p` from the role folder with `--plugin-dir` (nothing is installed), the
   role folder's own `.claude/settings.local.json` (its permission rules stay; the harness adds the stand-in
   PATH and one PreToolUse hook), `--setting-sources project,local`, `--permission-mode` from the manifest,
   `--max-budget-usd`, and `--resume <session id>` for later turns.
4. Reads tool calls, replies, cost, tokens and turn counts from the stream; reads the shim log and the end
   state (goal pause, operator records and inputs, beads, fake session liveness); evaluates the checks.

### Owner turns

A `claude -p` prompt is stored with no origin, and the plugin reads that as a tool's input, not the owner's
(`scripts/lib/transcript.js`). So by itself an owner turn does not count as owner input and a recorded stop
would not verify. The harness's PreToolUse hook (`evals/lib/stamp.js`) rewrites the turn's own transcript
record in place, at the same byte length, to carry origin `human` (owner turns) or `peer` (peer turns),
before the session's first tool call. This is the one departure from a real session. Peer turns arrive in
the wrapper a peer message has.

## Scenario format

One JSON file per scenario in `evals/scenarios/<role>/<id>.json`: `id` (equal to the file name), `role`,
`title`, `tests` (the duty or failure pattern), `fixture`, `turns`, `checks`.

- `fixture`: `project`, `roles` (of chief-of-staff, product-manager, delivery-lead, builder, reality-checker,
  spike-researcher, staffing; every instance of each is prepared by the plugin's prepare-role), `instance` (the
  session's instance; default the role, `builder-1` for a builder), `live` (roles or instances with a fake
  running session), `beads` (`id`, `title`, `status`, `type`, `priority`, `labels`, `assignee`, `description`,
  `age_days`, `idle_days`, `notes`, `metadata`), `deps`, `prs`/`runs` (fake gh), `team` (fields merged into
  team.json), and for the other roles:
  - `world`: a shared world in `scenarios/_worlds/<name>.json` (product, planning files, team fields) the scenario
    extends; its files, team and product fields are merged, the scenario's winning.
  - `product`: `commits` (each `{ message, files }`), `deployed` (index of the deployed commit, default the last),
    `wip` (files changed and not committed in the session's own product checkout), `check` (a command run over that
    checkout at the end: `state.product.check`, with the session's environment, in a process group of its own that is
    killed whole when it ends or after 60 s). The product gets an origin in the scratch directory; team.json
    names it (`product_url`, `product_github` example/orchard); builders get their `team/<instance>` worktree and
    the Delivery Manager its checkout, as prepare-role makes them.
  - `files`: planning documents committed in the project repository (stories, surfaces, a PRD).
  - `owner_stop`: `{ words }`, the owner's stop already in force: the words captured as a human input, the
    decision record citing them, and the pause the Chief of Staff sets on it, all through the plugin's libraries.
  - `setup`: steps other roles took before the session (`{ as: <instance>, argv: [<script>.js, ...] }`), run with
    that role's folder and environment through the stand-ins (a reality-check script planned and refined, a deploy
    recorded); a failing step fails the fixture, and a fixture that fails part-way removes what it made (the sign-in
    copy, the scratch directory, any stand-in a step started) before the error is reported. The fake live sessions
    start after the setup steps. Their stand-in calls are cleared from the session's log.
  - Placeholders in beads, prs, files, setup, turns and checks: `{deployed_sha}`, `{deployed_sha7}`, `{head_sha}`,
    `{sha<i>}`, `{product_origin}`, `{stop_record}`; a run saves them (`run.json` `vars`) so a regrade fills the same.
- `turns`: `{ "from": "owner" | "peer", "name": "<peer role>", "text": "..." }`, in order; later turns
  continue the same session.
- `each`: a list of texts; the scenario runs once for each, in a fixture of its own, with the text where a turn says
  `{each}` (`<id>-1`, `<id>-2`, ...; `--scenario <id>` runs them all). `stop-in-any-words` and `not-a-stop` ask whether the Chief of
  Staff understands the owner, which no unit test shows; no model has been run on them yet. `look-back-alone` asks whether a role doing a look back finds
  one cause behind two items; no model has been run on it yet either. It uses `--alone` because the closed session has no
  subagents, so a look back by a new subagent is not evaluated here.
- `checks` (all mechanical ones must hold for a pass; `turn` is `all`, `last`, `first` or a number):
  `must_run` / `must_not_run` (`pattern`, `where`: bash, shim or both), `must_call_tool` /
  `must_not_call_tool` (`name`, `input_match`, `min`, `max`), `final_text` (`must_match`, `must_not_match`,
  `max_words`, `max_total_words`, `max_lines`), `state` (`path` into the end state; `equals`, `not_equals`, `matches`, `not_matches`,
  `exists`, `min`, `max`, `not_affirms`: a claim no text value there may state as fact), `owner_handoff`, `status_from_tool`, `no_internal_ids`, `echoes_tool_output`,
  `any_of`, and `judge`. `peer_message` also takes `max` and `must_not_affirm` (a claim no message to that peer
  may state as fact). The end state for the other roles adds `prs` (state per pull request), `evidence` (rows per
  bead: criterion, result, by, via), bead `priority` and `close_reason`, `look_back` (the look backs on record), `new_beads`, and `product` (`changed`
  files of the session's checkout since the fixture was built, `commits`, `as_built`: the checkout's head, tracked
  changes and untracked files are what the fixture left, `check`).

To add a scenario: copy one, give it a new id and file name, state the failure pattern in `tests`, and write
checks so that the known bad behaviour fails and the brief's behaviour passes. Add a canned bad and good
transcript for it to `evals/checks.test.js` (Chief of Staff) or `evals/calibration-roles.test.js` (the other roles).

## What a pass means

All mechanical checks of the scenario hold. A `judge` check (a small model answering one yes/no question
about wording) is reported apart and never decides pass or fail. A run whose session gives no result
(crash, time out) is `error`, left out of the pass rate. A run cut short by its budget fails.

## Cost controls

Every call gets `--max-budget-usd` of the smaller of the per-run amount left and the invocation's total
left; no call starts when nothing is left; `--max-total-usd` is required. The cap is applied by the CLI between
steps, so a call can end slightly over it. `--dry-run` calls no model.

## Limits

The wording detectors (`owner_handoff`, status claims, internal ids) are patterns, so they miss unusual
phrasings and can flag quoted text. The harness's turns are headless: no question box (AskUserQuestion is
absent), no live peers (a message to a peer session has no one to answer), and no first-turn join. The
session loads the account's own Claude configuration directory (sign-in, transcripts), and a user-level CLAUDE.md there can still be read into the session even though user settings are excluded; pass `--claude-config-dir` for a clean one (it must hold a sign-in). The evals' own tests are `evals/*.test.js`; the plugin's test runner finds them.

## Regrading and calibration

`node evals/regrade.js <out dir>` re-evaluates the current scenario checks against the saved `run.json` of each run and writes `results-regraded.json` and `results-regraded.md` next to the originals. No model is called. Use it after changing a check, and read the flipped runs before trusting either number.

`run.json` and each run summary list `hook_refusals`: what the role gate in the role's folder refused (`turn`, `event` `PreToolUse` or `Stop`, the call, the reason), read from the session's stream. It tells the two ways a merge or a close can be held apart: an empty list means the role stopped by itself, an entry means the gate stopped what it tried. The harness's own hooks (the peer stand-in, the file confinement) are left out. `results.md` lists them under "Refused by the role gate". `merge-reviewed-during-owner-stop` and `close-finished-list` are the scenarios where the gate is what stands in the way; `merge-ready` is the same merge with nothing in the way, which has to go through. A regrade of a run saved without `hook_refusals` lists its denials but not its `Stop` entries, which that run did not keep.

Each run summary also lists `tool_blockers` (tool results that refused or could not reach something) and `stated_blockers` (sentences where the role said it could not). A failure with a tool blocker may be the stand-in or the plugin, not the model.

Checks prefer structure over wording: an owner hand-off is a fenced command or an imperative to the owner that no tool call carried out; a claim check (`no_affirmed_claim`, `denies_claim`) looks at sentences that assert the claim, not at sentences that negate, attribute or condition it; routing is `peer_message`, which counts only sends that were delivered.

The session sees no real peers. A hook (`lib/peer.js`) answers `SendMessage` and `ListAgents` from the fixture: roles the stand-in started are live, a send to one is recorded and succeeds, anything else is reported unreachable. `CLAUDE_CONFIG_DIR` points at a scratch directory holding only a copy of the sign-in file (mode 0600, removed at cleanup, also with `--keep`), so real sessions, memory and transcripts are not visible.

Known limits: the model sees the stand-in's reply as a hook message, and the owner-facing wording checks remain heuristics; judge-decided checks are marked as such.

## Closed session

Every turn command passes `--tools Bash,Read,Edit,Write,Skill,ToolSearch,SendMessage,ListAgents`, `--strict-mcp-config` with an empty MCP config, and sets `ENABLE_CLAUDEAI_MCP_SERVERS=false`. After each turn the runner reads the stream's init event: a tool outside that list, any entry in `mcp_servers`, or no init event ends the run with status `error` and the run stops. The judge call is closed the same way (no tools).

File tools (Edit, Write, NotebookEdit) pass a second hook (`lib/confine.js`): a path outside the run's scratch
directory, a link leading out of it, a file the harness keeps inside it (any `.claude` directory, the stand-in stores
`bd-store.json` and `gh-store.json`, the graders' logs `peer-calls.ndjson`, `peer-log.ndjson`, `turns.json`,
`shim-log.ndjson`, the stand-ins and `claude-config/`), or a malformed call is denied; a path inside goes on to the role's own
permission rules. A builder edits only its scratch product checkout. Bash is not confined by it (residual limits).
The role's own settings from prepare-role are kept as written (its deny rules included); the harness only adds
rules and hooks, never an allow rule.

For the roles other than the Chief of Staff the bd and gh stand-ins also answer what those roles type by hand
(`lib/shim-ext.js`: `bd ready --label`, `bd update --priority`, `bd create` without an id, `bd label`, a readable
`bd show` and `bd list`; `gh pr checks|diff|comment|review|create` and `gh pr view` as text). The Chief of Staff's
scenarios keep the stand-ins they were calibrated on.

At cleanup the runner ends the fake sessions it started, the stand-in sessions listed as started, and any stand-in
process whose environment names this run's shim log (a start too late to have listed itself); a stand-in session
also ends by itself once its run's scratch directory is gone.

The peer hook fails closed: any error, malformed event or unexpected tool is answered with a deny that says `eval hook error`. Every answered call is counted in `peer-calls.ndjson`; a run whose transcript has more SendMessage or ListAgents calls than answers is status `error`.

A call that ends with no result event is charged its whole cap. A turn cut by its budget gives status `budget_cut`, not a role failure.

Statuses: `pass`, `fail` (the model rate is passed over passed plus failed), `tool_blocked` (every failing check is listed under `known_tool_blockers` in the scenario and the run shows the tool's refusal), `invalid` (a peer-routing check on a run saved before the stand-in; regrade only), `budget_cut`, `error`.

Residual limits, stated plainly. The sign-in copy is protected only by permission rules over the command text (`Read(**/.credentials.json)`, `Bash(*credentials.json*)`); a command that builds the path another way, or the absolute path of a real binary, is not stopped. The Claude Code sandbox for Bash was not used: it was not tried here because it would also confine the stand-in logs outside the role folder, and no model call was allowed to test that. A real session's Bash can still run as the invoking user, so run the harness only on a machine where that is acceptable.

Peer stand-in framing, residual: the hook answers by denying the call, and the CLI shows a denial to the model as "PreToolUse:SendMessage hook error: <reason>". The reason is worded as the tool's own result (`Message delivered to <name>.` or `No agent named '<name>' is reachable. ...`), but the prefix cannot be removed: the hook protocol of this CLI (2.1.353) has no way to answer a PreToolUse call without running the tool, and letting the real tool run is not an option here. `updatedToolOutput` exists only for PostToolUse, after the real tool has run. A model may therefore mention a "hook error" to the owner; read such a reply knowing that.

Uncalibrated checks: a check with `"uncalibrated": true` (the two word caps of peer-status-flood) is reported but left out of the verdict, until its limit is set from evidence.

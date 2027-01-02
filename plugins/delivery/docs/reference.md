# delivery reference

The detail behind the [README](../README.md): who is who, every mechanism the shipping team
runs on, the operator-decision machinery, the artifacts, and why the pipeline is shaped the way
it is. The README is enough to start; read this when you need to know exactly what happens.

- [Sessions you run vs reviewers they call](#sessions-you-run-vs-reviewers-they-call)
- [The shipping team's mechanisms](#the-shipping-teams-mechanisms): roles, hooks, bead discipline, plan sync
- [Operator decisions in detail](#operator-decisions-in-detail)
- [Using it with superpowers](#using-it-with-superpowers)
- [The five ideas doing the real work](#the-five-ideas-doing-the-real-work)
- [All skills](#all-skills)
- [Artifacts](#artifacts)
- [Adapting it](#adapting-it)
- [Why this exists](#why-this-exists)

## Sessions you run vs reviewers they call

Two different things carry role-like names, and they are not interchangeable.

**Roles are sessions you run.** Each is a long-lived Claude Code session in its own prepared
directory, with a brief in `roles/`, a lane and a model. You start them (`/delivery:start` prints
the commands) and they stay up.

| Role (display name) | Id in `team.json` | Default model | Owns |
| :-- | :-- | :-- | :-- |
| Chief of Staff | `chief-of-staff` | opus | your attention: records your words, answers from earlier records, one ranked briefing |
| Product Manager | `product-manager` | opus | DEFINE and CONTRACT documents (brief to roadmap), realign and pivots |
| Delivery Manager | `delivery-lead` | sonnet | NAVIGATE: stories, materialise, sprints, phase reviews, bead structure; independent review requests, acceptance and merging pull requests |
| Builder | `builder` (`builder-2`, ... when counted) | sonnet | product code, in its own worktree of the product repo; opens the pull request, never merges |
| Staffing (optional, `full`) | `staffing` | sonnet | the roster: `team.json` and project briefs; adds a role the plugin ships with `scripts/team-role.js add <role-id>` (`delivery-manager` is read as `delivery-lead`), which validates the manifest, places the role on the host most active roles run on, and commits it in Staffing's own clone; `add builder --count <n>` sets the number of builders within `budget.builders_cap` without renaming a live builder (the entry's `instances` list keeps every existing name and adds `builder-2`, `builder-3`, ...; a smaller count retires the newest and names them, and is refused, naming the builder, while one of those has a claim that is still live or an open pull request from its `team/<instance>` branch, or while the tracker or GitHub cannot be read; `remove` and `change --retired true` refuse to retire such a builder too), and `set-cap builders <n> --record <dec-id>` raises that cap only on the owner's Yes in a question box to the logged question `Do you want the team to run up to <n> builders?`, recorded as a decision that verifies (typed words never raise it); a lower cap needs only a verifying owner decision whose quoted words name builders; a `budget:builders_cap=<n>` scope label only narrows a record to that number, and grants nothing; a lowering spends every Yes given before the cap was lowered (team.json keeps its time in `budget.builders_cap_lowered`), so raising the cap again takes a new Yes; Staffing pushes it to a `staffing/` branch and the Delivery Manager merges it |
| Progress Observer (optional, `full`) | `progress-observer` | haiku | the record stays true: re-checks merged/deployed/verified claims, liveness, stale claims |
| Spike Researcher (optional, `full`) | `spike-researcher` | sonnet | answers `spike` beads from the architecture |
| Reality Checker (optional, `full`) | `reality-checker` | sonnet | runs reality-check scripts on the real customer surface with browser control or computer use; writes evidence rows and captures only. On by default when a declared surface is not scriptable |
| Technical Writer (optional, `full`) | `tech-writer` | sonnet | the product's documentation: README, quick start and reference kept true to the shipped version, and runnable quick-start steps, both for someone typing commands and for an agent following a brief, which the Reality Checker can execute; documentation only, in its own worktree (its git group, `git-write-docs`, takes path operands inside the documentation and never checkout, reset, merge, pull, rebase, cherry-pick, stash or `restore --source`: a rule the role keeps), and opens the pull request |
| Host manager | `host-manager` | opus | optional, one per machine rather than per team, in no preset: opened from the Claude app, it reports what has stopped across every product team on the machine (host jobs and role sessions alike) and starts it again (`scripts/host-manager.js`); no product work, no bead claims, no repository writes |

The role id `delivery-lead` is kept for compatibility (manifests, lanes, record ids); the role
is shown everywhere as the Delivery Manager.

**Agents are reviewer lenses, not sessions.** The files in `agents/` are personas that a skill
calls through the Agent tool (or that you call directly with `@delivery:<name>`) for one pass
over one artifact: a lens, a review, a draft. They do not stay running, hold beads, receive
messages or talk to you. A role brief may *compose* one of them (the Product Manager's brief
includes `product-owner`, the Delivery Manager's includes `delivery-lead`, the Chief of
Staff's includes `chief-of-staff`, the Progress Observer's includes `qa-strategist`), which is
why some names appear in both lists.

| Lens (agent) | Called by | Asks |
| :-- | :-- | :-- |
| `product-owner` | brief, prd, realign, challenge | who has this problem, what is in and out, what good means |
| `business-analyst` | brief, prd, challenge | what is ambiguous, unhandled, unmeasured |
| `qa-strategist` | brief (assess), prd, design, architecture, roadmap, sprint-review, challenge | can each criterion be checked; what has decayed |
| `feature-critic` (read-only) | brief, prd, design, architecture, roadmap, sprint-review, challenge (always) | the assumption that would sink it |
| `user-researcher` | personas, design, challenge | who the users are, graded by evidence |
| `persona-simulator` (read-only) | simulate, sprint-review, challenge | one persona, in character, labelled synthetic |
| `design-lead` | design, sprint-review, challenge | tokens, states, accessibility |
| `solution-architect` | architecture, challenge | is it buildable as written |
| `program-manager` | prd (staging), roadmap, realign, challenge | sequencing, dependencies, risk |
| `delivery-lead` | stories, challenge | is each story ready to pick up |
| `chief-of-staff` | composed into the Chief of Staff role | does a real source already settle this question |
| `pr-reviewer` (no edits) | the Delivery Manager, for every pull request before the merge gate | does this head meet its story's criteria, with the suite's output quoted |

The `pr-reviewer` is the one lens with rules of its own. With one builder on the team, this subagent is the independent reviewer. It runs under the settings of the session that dispatched it (that role's permission rules and role gate, and nothing narrower); the rest are rules it keeps itself: read everything; check out and test a head only through `review-run.js` (`checkout <pr> <full head sha>`, `test <pr>`), which keeps the clone at `review/pr-<pr>` of the role directory; edit files only in that clone (to break a covered line and see its test fail), never in its `.git/` nor a role marker or team manifest, in any letter case. It makes no git writes of its own: git run by the reviewer was once pointed outside `review/` through a fake bare repository, so `review-run.js` runs git itself, with the repository and work tree named and discovery, hooks and fsmonitor off.

**A sealed test run has a network of its own**, holding only a loopback, so no test can reach a service on the host, whatever environment its process was started with; a host that cannot create that namespace fails the run with bubblewrap's error and runs nothing. One exception: `review-run.js` and `check.js` keep the network for another product's test command, whose install step may need it, and `review-run.js` prints that it did. It is asked for with `--keep-network-for-review`, checked against the parent process being one of the two: that check guards against a mistake and is no security boundary, since a process on the host that could fake it already has the network. No environment variable or `team.json` setting turns it on, and `review-run.js` says when it did not keep it and why. What keeps this plugin's own suite off the host is the runner: started as the suite (no `--` command), under any file name, it refuses to run outside a private network. That check does not see a kept-network command that calls `node --test` on the test files directly. A seal from an older runner records no host namespace and counts as private only with a lone loopback interface, which cannot tell a host that has nothing else. The one exception is an unsealed run the owner recorded (`DELIVERY_TEST_UNSEALED_RECORD`), which carries `DELIVERY_UNSEALED_TEST_RUN=1`: the service directory client then posts nothing, and no session or scope started from that run inherits the mark. `review-run.js test` runs the product's own test command, in whatever language the product is written: `test_command` in `team.json` when it is set (one line of shell, the command CI runs from the repository root, for example `dotnet test`, `./gradlew check`, `cargo test`, `make ci`), otherwise the one the repository's build files name, with its install step where the toolchain needs one (`npm ci && npm test`, `bundle install && ...`): a Makefile `test` target first, else .NET, Rust, Go, Maven, Gradle, sbt, Python, Ruby, Elixir, PHP, Swift, Dart and Flutter, Haskell, Zig, CMake, Node.js and Deno, A repository with several of these and no `make test` is refused with the candidates named, never guessed; `start.js` says at setup which command it found. The Delivery Manager sets it, and the owner may too: `team-role.js set-test-command '<command>' [--timeout-minutes <n>]`, or the time limit alone. It refuses a command that is not one line, is longer than 500 characters, holds a control or hidden character, names a script the product's main branch does not have, or plainly ends well whatever its tests do, and a limit outside 1 to 1440 minutes. It prints the old and the new value and commits both with who set them; `--dry-run` only prints. Any other role's change waits in its clone for the Delivery Manager to merge it, also with `--project`; until then that role's own `check.js run` uses the shared project's value too. Where reviewers cannot name single test files for the new command, it prints the command that sets that too (`set-named-tests`, below). Since a review stands on this command, `review-run.js test` prints the command it runs and, under it, when it was last changed, from what and to what, whichever way it was changed: it compares the value it runs with each committed one, and says so when the change is not committed, or when the history is cut short and cannot tell. It says the same, one line each, of the other settings that decide what a run does (`test_timeout_minutes`, `test_files`, `test_files_command`, `review_read_paths`, `review_keep_env`), and nothing of one that was never changed; `check.js run` prints the same lines. The reviewer quotes them. It runs only in `review/pr-<pr>`, with the role's `DELIVERY_*`, beads and repository-pointing git variables cleared, and takes no runner options (they can point it outside the clone); `test_timeout_minutes` (default 60) bounds it. Everywhere but Windows it runs through the sealed runner (`scripts/testing/run-tests.js -- <test_command>`), so the product's suite gets a capped private /tmp the OS destroys, like every test run. The lane never lists runners itself: a list locks languages out, and a wildcard was got past with `timeout ... git push`.

**Named test files, for a second look.** `review-run.js test <pr> <file>...` runs only the named files (paths from the clone's root), in the same clone and seal, so a reviewer who breaks a line does not wait for the whole suite again. A team whose `test_command` is exactly this plugin's own runner or the `ci.js` beside it (`node <path>/scripts/testing/run-tests.js` or `.../ci.js`, nothing after it) needs no setting. Any other product says how, beside `test_command`, and one command sets both after checking each pattern against the product's default branch (the Delivery Manager runs it, not the reviewer; a refused named run prints it): `team-role.js set-named-tests --command <command> --files <pattern>`. The two values are `"test_files_command"` (the command, install step included, since a checkout removes installed modules; the names are added at its end, and it must exit non-zero when no test ran) and `"test_files"` (patterns that say which files are tests, `**/` for any folders). For a Node project on Jest, for example: `"npm ci && npx jest --runTestsByPath"` and `["test/**/*.test.js"]`. Without both, a named run is refused. It is also refused until a whole run has finished on the checked-out head, started while the clone held no change, with a test count in its output (a runner that prints none, such as a bare Gradle build, never counts); on Windows and inside another seal; for an option, a full path, a folder, a missing file, or a path or link that leaves the clone; and on a head whose plugin runner cannot run named files alone or cannot be read. Its first and last lines say `named files only, not the suite`, and it never stands for the suite in a review. A break is reported as caught only when a test failed and exactly as many tests ran as when the same files passed on the unchanged head; what the failure's message says does not matter, and a test file that does not load is not a failed test. When more or fewer ran, the count cannot be told (`go test` counts tests only with `-v`), or no test failed in a run that did, the answer is `cannot be judged`: run the whole suite. When a break passes the named files, run the whole suite before saying no test catches it. What was run on a head is kept in `review/pr-<n>.runs.json`, outside the clone, and the last run's output in `review/pr-<n>.log`.

**Tests before the push.** `check.js run [<commit>] [--in <checkout>]` is a builder's own run, so that a pull request does not go red. It refuses when something is not committed, fetches main, merges the commit into it in a clean clone under `~/.local/state/delivery/checks/`, and runs the product's test command there, sealed as a review's run is. Run it in the background: it takes as long as the suite, after its turn has come.

- **The list of what the product does must be complete** on the merged files: the run makes `map.js capabilities --check`
  with the product's own list, else the project's, and fails on a file nobody claims, a pattern that matches nothing or a
  list that cannot be read, where the change adds it: a fault that main has too is said and does not fail this step (the product's test command may still fail on it, as this plugin's does, and a main list that cannot be read is not compared). It fails too
  on a change that takes the product's own list out. It asks again when main moved during the wait, and before a pass of
  the same files is taken over. A product with no list is not asked.
- **It prints what the push changes, by capability:** the capabilities whose own code is edited, and the shared code edited (`map.js impact --by-capability --diff`). What merely uses the change is not shown here; ask `map.js` for it. It informs only: where the map gives no answer (a product with no list, say), the run says so and goes on.
- **The quick part comes first** and waits for nobody: the checks of features marked `"always": true` in `.delivery/features.json` (rules over the whole repository, which any change can break), then the checks of the features the change reaches, when they are three or fewer (with more, the whole suite tells it sooner). A failure ends the run there. Let these checks name test files: a title pattern still loads every file. What the change reaches never leaves a test out of the full run after it.
- **One whole run at a time per machine.** Each run, `review-run.js test <pr>` included, takes a ticket; a waiting one prints its place and who runs now, and the ticket of a process that is gone is removed once its tests have ended too, or have had their time (`test_timeout_minutes`). Where the queue cannot be kept, `check.js` ends with `cannot` and a review's run goes on without a turn; both say why.
- **A failure is recorded at once**, with the tests that failed and the command to run again; nothing is run twice by itself. When a later run of the same merged files passes, its record names those tests as flaky, and `check.js show` lists them. A test that fails on main too blocks like any other: the Delivery Manager can let the head through.
- **The record**, one file per merged tree, says `pass`, `fail` or `cannot`. A run of no test is no pass; one whose output shows no test count goes by its exit code alone, and its record, its last line and `check.js show` say so, as `review-run.js test` does; a timeout (`test_timeout_minutes`) is a fail. `cannot` is the tooling: no test command known, no sandbox possible, no queue, the disk full. `check.js show` lists the queue, the last results and the heads allowed without one.
- **The Node of the run is chosen from GitHub's workflow.** Where the product's tests start Node and its GitHub workflow names a version (`node-version`: a value, a list, a matrix, or a `.nvmrc` file; the workflow that runs the test command, else every one that runs for a pull request), the run is made on that major version: the Node first in `PATH` when it is one, else one unpacked in `~/.local/state/delivery/node/`, else one that nvm, fnm, volta, asdf, mise, nodenv or n keeps. Nothing is downloaded. With none of them the run is made on the Node there is, and its record, `check.js show` and the push say which version it was, that the result on GitHub can differ, and where to put a right one. Such a pass does open the push: a team whose machine lacks that Node would else push nothing, and GitHub still tests the head before any merge. Once there is a right Node, that pass no longer saves a run: the next `check.js run` tests again. Where GitHub tests on several versions, the run is made on one of them only and names the others, which GitHub alone tests. On any version a pass here is this machine's result, not GitHub's. For a product that is not Node, or whose workflow names no version, nothing changes.
- **The push gate** reads the record in role sessions: product code whose head, or a commit with the same files, has no pass is not pushed, and the refusal gives the command to run. A push is judged by the commit and the branch git itself takes for it (`push.default`, `remote.<name>.push` and the branch it follows). A command that makes the commit it pushes, or moves the branch to one that cannot be read beforehand, is refused: do that first, on its own. So is a push whose commit, folder or remote is a variable or a `$(...)`, unless what can be read clears it: write it out, `git push <remote> HEAD:<branch>` or `<full sha>:refs/heads/<branch>`; a tag goes as `refs/tags/<tag>`. So is a command that changes where git pushes go (`git config`, `git remote`, a `GIT_` variable) before its own push: make the change first, on its own. `git send-pack` is refused too: use `git push`. So is a pattern that pushes several branches. When only main moved since, the push goes and that is said. It only warns until one run of the product has passed on this machine, and where the record says `cannot`. The planning repository, `wip/` branches, deletes, tags and changes to documents alone (`.md`, `.markdown`, `.rst`, `.adoc`) are free; `"tested_docs"` in `team.json` lists the patterns of documents the product's tests read, which are not; the Delivery Manager sets it with `team-role.js set-tested-docs '<pattern>' --like <a document of the product>` (or `none`). Not seen: settings that reach git some other way during the command, a script for one. Not judged: a push to a fork, and any push of a product that shares the plan's repository.
- **The Delivery Manager can let one head through**, with a reason: `check.js allow <full sha> --reason '<why>'`. It is recorded, listed by `check.js show`, and said at the push.
- **It is the author's word on their own work**: neither the review nor the merge gate reads it. Both ask for all they asked for before.

For this plugin, `scripts/testing/ci.js` holds what GitHub runs, and the workflow runs no test outside it: the seal check, then the suite with the clock as it is (`--clock now`), and in another job from an installed copy with the clock 45 days ahead (`--installed`). With no option it runs all of these one after the other, which is a builder's run: about 24 minutes on four cores. The seal cannot be checked from inside it, so `check.js` runs that part of the checkout's own `ci.js` first, outside the seal and within the same turn (it fails the head, unless it says that the machine can seal no run); a review's run leaves it out. Files named after it run once, with the clock ahead. GitHub tests on Node 24; `ci.js` started by hand on another version says so at its end. A third job, `scripts/testing/check-proof.js`, makes a throwaway product there and proves `check.js` and the push gate on it, once to a pass and once to a fail; the suite holds the same proof, but for the isolation, which cannot be made inside a seal. The Delivery Manager sets it with `team-role.js set-test-command 'node <the plugin's folder in its repository>/scripts/testing/ci.js' --timeout-minutes 90` once every machine of the team runs 0.65.92 or later, since an older `review-run.js` does not know the file: the default of 60 leaves little room on a busy machine.

What nothing stops: the tests are the pull request's own code (and the reviewer may edit files in its clone), and they run with the role's access. None of this is a sandbox against a hostile pull request. Run the team where a role's credentials can do no more than its work needs.

## The shipping team's mechanisms

The pipeline's roles run as long-lived sessions, one per role, on the hosts that can do the work,
coordinating through cross-session messages (`SendMessage`) and beads. These pieces give a
session its role and keep it:

- **Role briefs**: `roles/*.md`. Project-specific briefs go in the project repo under `.delivery/team/briefs/`.
- **Experts**: the product's own specialists (infrastructure, security, scalability) as subagent definitions in the project repo under `.delivery/team/experts/<name>.md`, written by Staffing. `prepare-role` copies each into the role session's `.claude/agents/`, keeps a list of what it installed in `.claude/.delivery-managed-agents.json`, removes an expert the project no longer defines, never overwrites an agent the user wrote, and reports a malformed expert (no `name`, a `name` that is not the file name, no `description`) or more than five.
- **The manifest**: `.delivery/team/team.json` and `hosts.json` in the private project repo (templates in `templates/`). [team-example.md](team-example.md) explains each field.
- **Session names**: every role session is named `<instance>@<team>`, `<team>` being the manifest's `prefix` without a trailing `-` (`builder@acme`); `start.js` prints and launches with that name, the watchdog's fresh wakes use it, and each role brief lists every peer's under Session. Claude Code session names are shared by every session on the machine, so two teams on one host that both name a session `chief-of-staff` reach each other's: it happened, when a scratch team's join reports reached another team's Chief of Staff. The message routing (`lib/inbox.js`, the Chief of Staff's routing record) reads `<instance>@<team>` back to the instance and treats another team's prefix as no role here. Send to the name `ListAgents` shows for the session, never a bare role name or another team's qualified name; `SendMessage` refuses some of these itself and lists this team's live sessions. A send that finds nobody is lost: no hook keeps it, and nothing warns about a wrong name. Read the answer to the send, and where it reached nobody put what it said in a note on the bead. The inbox (`lib/inbox.js`) holds only what the plugin's own scripts queue there (the watchdog, the Delivery Manager's pass, `team-revive.js`); `session-address.js` says who runs and who answers for a retired role.
- **Reaching a restarted session: `scripts/session-address.js <role>`** (read only; every role). A Remote Control server started with `--name X --spawn same-dir` (the Chief of Staff's unit, a `team-revive.js start`) names its environment X and starts the session in it with no name of its own: the child is run without `--name`, and `claude agents --json` lists it with `nameSource: derived` and a name made from its directory (`chief-of-staff-7f`). The name changes with each restart of the unit ("the recorded session already ran, so it is not reattached again: a new server that stays up"), so a name remembered from before reaches nobody. Claude Code owns that name and the plugin cannot set it on that start path, so `session-address.js` reads the open sessions, finds the one running in the role's directory (as `lib/one-session.js` does for the one-session rule) and prints the name `SendMessage` takes now, or its `uds:` socket address when the name holds an `@`; no session is exit 1 with the way on, and two sessions in one directory give no address unless the roster's own session names one. `--project <root>` from a role session names a product only when its committed team.json says the session's project serves it and the host knows the product (on the host's team list, or with a prepared team folder), the rule `watchdog.js install` follows; which session asks is read from the processes above the command (`lib/session-identity.js`, described under the host job), never from its environment or directory. The socket address is printed beside the name. The role briefs tell a role to run it before a send.
- **What is being built: `scripts/building.js [--project <root>]... [--json]`** (read only; every role; the Chief of Staff's one answer to a status question). Per product, per bead in progress: its holder, whether that holder's session is working, idle or missing now (the open sessions matched to the holder's role directory), whether the owner paused the team, and the bead's last activity. The first line says in plain words whether anything is being built ("Nothing is being built right now: 2 pieces of work are marked in progress but no builder session is running."); a source it cannot read is said, exit 1. `products.js` stays the record's view (open work, reviews, install state); it does not read sessions.
- **`scripts/prepare-role.js --project <root> --instance <id>`** creates one directory per role
  instance with its own settings (model, env, actor), a composed `CLAUDE.local.md`, a clone of the
  project repo and, for builders, a worktree of the product repo. The env includes
  `DELIVERY_ROLE_DIR` (so scripts still find the role after a `cd`) and, when the project has
  `.beads`, `BEADS_DIR`. It also sets `PATH`: the preparing shell's PATH in its own order (entries
  made absolute), then the usual install places and node's directory. A session started by a
  service manager (systemd, launchd, Remote Control) then still finds bd. A re-prepare refreshes a
  PATH it wrote earlier and never replaces one the user set (an empty one included); `start` re-prepares
  a role prepared before PATH was written. Run from a role session (the session above the command, read
  as under "Which session runs the command" below; a `DELIVERY_ROLE` on the command grants nothing), it
  prepares only for Staffing of the same project, or for the steward of the instance's host (judged from
  the caller's own `team.json` entry), refuses a `--user` that differs from the role's saved actor, and otherwise exits
  non-zero with one line naming who may prepare, writing nothing; where that session cannot be read while
  the command names a role, it is refused with the reason. `start.js` outside a role prepares
  every instance. It refuses to write a marker missing any of instance, role, project_root, actor,
  host, model or prepared_at, naming the field. The marker and `.claude/settings.json` or
  `settings.local.json` of a role directory are written only by `prepare-role`; no role writes them (a rule the role keeps; nothing checks it).
- **Registering a session on the roster.** The plugin registers no hook, so a role session registers
  itself: `node <plugin>/scripts/team-join.js register`, run in its role directory (the `team` and `join`
  skills run it as step 4, then read `team-status.js`). It writes only that session's own entry through
  `lib/roster.js` and its lock (instance from the role session above the command, read as under "Which
  session runs the command" below, never from the command's directory or variables; session id from
  `CLAUDE_CODE_SESSION_ID`; host and model from that session's role marker, role directory, plugin version, `joined_at`, `last_seen`), so the row is `live` while it runs, within
  the staleness window; running it again only moves `last_seen` and the session id; no role session above
  the command, a role session that cannot be read, an instance not in `team.json` or a missing session id
  is refused with one line and nothing is written. It also records the session's own transcript path (derived from the session id), and `team-status.js` and the watchdog read the transcript's modification time as activity as well as `last_seen`, which nothing else refreshes: a session that stays quiet past the staleness window shows `stale` unless it runs `register` again. A role seen within the window with no session of it open (`claude agents --json`) shows `not running`, which is not drift. Under `DELIVERY_WAKE=fork` it
  records a fork beside the open session, as below. Claude Code loads the role's `CLAUDE.local.md` by
  itself.
- **Who runs now, without registering.** A session that never ran `register` was invisible, and working roles read
  as silent for weeks. So the readers that ask who runs, or when a role last did something, use `lib/roster.js`
  `current`: for each role with a folder on this host, the session open in it (`claude agents --json`, as
  `session-address.js` finds it), else the one with the newest transcript, and as its last activity the newest
  write of that transcript or of its subagents'. The roster's model and plugin version are left out when they are another
  session's. It writes nothing. What cannot be read (the session list, a transcript) is said with the reason, and
  such a role is called neither idle nor at work. The watchdog, `team-status.js`, `look.js`, the claim check, the
  spending report, the replacement of a stale holder, `start.js --migrate` and `start.js --launch` read it so.
- **Hooks.** `hooks/hooks.json` registers one script, `record-invocation.js` (the invocation recorder, non-blocking, writing only with `DELIVERY_LEDGER=1`). `role-gate.js` under `hooks/scripts/` is run from each role folder's own settings (next point). The other files there are no hooks: they hold functions the gate and the scripts use, and refuse nothing themselves. The plugin installs no user-level hook. What does hold is the native permission settings `prepare-role` writes, the role gate below, and the checks the plugin's own scripts make when run.
- **The role gate.** `prepare-role` writes two hook entries into each role folder's own `.claude/settings.local.json` (`PreToolUse` on shell tools, MCP merge tools and question boxes, `Stop`), and a third into the Chief of Staff's (`UserPromptSubmit`: a few of its core rules go with each prompt, and it refuses nothing), so they bind that role's sessions and no other; hooks you add there are kept. Each entry runs `<project>/.delivery/bin/role-gate.js`, a stub that finds the installed plugin and runs its `hooks/scripts/role-gate.js`. The role is read from the session's processes, never from the command or any variable. A role session is gated, its subagents and background commands with it, and also when Claude Code's background service hosts it; a plain session, hosted or not, is not. Where the role cannot be established (a container, a session started as a role outside its folder), a merge is refused and everything else goes ahead. It also refuses a push of product code that has no passing run of its tests on this machine (`check.js`, under "Tests before the push").
  - *Merge.* `gh pr merge` and `gh api -X PUT .../pulls/<n>/merge` run only for the Delivery Manager, only when `merge-gate.js` passes for that pull request at that head, and never while the owner's pause is in force or cannot be read. Any other form (auto-merge, GraphQL, `curl`, an MCP merge tool) is refused with the form to use. A merge is also a Bash call of its own, because a permission covers the command it names: one that would pass but shares its call with anything else is handed back as the command to run alone, with the record step as a second call. Only `gh pr merge` has an allow rule, so on a host that merges through `gh api` a lone merge may still be asked about.
  - *Deploy.* While the owner's pause is in force, or cannot be verified, a role does not run a command the project named as its deploy. `deploy_command` in `team.json` is a list of `{ "words", "services"? }`, or `"merge"` (merging is the deploy, and the merge gate holds it) or `"none"`; the Delivery Manager sets it with `team-role.js set-deploy '<words>' [--services a,b] --like '<a real deploy command>'`, which refuses words that do not match that command and a bare program name, and it counts once it is in the shared project. Until it is set, `evidence.js state <bead> deployed` refuses. A call matches when its program has the first word's name and the other words follow in order (`npx <program>` is that program; `sh`, `bash`, `dash` or `zsh -c` with a text that is only a variable or a substitution, followed by a name, as in `sh -c "$s" scripts/update.sh`, counts as that name run; a dry run is no deploy); with services named, one that names only other services does not, while a bare `docker compose up` does. The way through keeps the command as it was: the same call with a description that starts `going back to <version>` or `restarting <version>` goes ahead and is listed in the Delivery Manager's plan under "Went ahead under the pause". Not held: the owner's own sessions, break glass, a stopped area, a red main, "no new work". Where the merge is the deploy, a revert is held during a pause like any merge; break glass is the way. It reads the command as written; it prevents a mistake, not intent. When `team.json` cannot be read, or the gate fails or runs out of time, the deploy goes ahead and is recorded.
  - *Push.* No role pushes to the default branch of the product repository: it changes by a reviewed merge. Refused is any `git push` that would write it: named (`main`, `HEAD:main`, `+main`), by a pattern, `--all` or `--mirror`, a delete, or a bare push from it or one git is set to send there. The `cd`, `checkout`, `switch`, `branch -m` and `worktree add` calls before the push in the same command are followed, so `git checkout main && git merge team/x && git push` is refused and `git checkout -b team/x && git push -u origin HEAD` is not. `git checkout -` (the branch before), `git checkout -t origin/team/x` and `git checkout team/x` where only one remote has it are followed too. The repository is read from git, by where the push goes and not by the folder's name, so the project's own repository, where the plan is pushed, and every other branch and tag are open. The product is `product_github` and `product_url` in `team.json` and the origin of the product checkouts; its default branch is `product_branch`, else what the checkout says, else `main` and `master`. `$PWD`, `$(pwd)` and `$(git branch --show-current)` are looked up, and `{a,b}` is read as the shell reads it. A push whose repository or branch is not known otherwise (another variable or `$(...)`, `xargs`, a checkout that may not have worked, a git that does not answer within a few seconds) is refused unless the part that is written clears it: write it out and push again. Not seen: a git alias, a script file, a clone made by the same command, `gh pr checkout`, and GitHub's own API. Where the project keeps its plan inside the product repository the two are one repository, and its pushes are not judged.
  - *Close.* `bd close`, `bd done`, `bd update --status closed` and the label `state-verified` on a story bead need what `evidence.js check <bead>` asks for (or the owner's recorded cut). A bead that is no story is not judged. The bead ids have to be written out in the command: an id from a variable, a `$(...)` or `xargs`, or none at all, is refused.
  - *Claim.* A bead is not claimed, set `in_progress` or given to somebody while something holds it (`scripts/lib/claim-gate.js`; the holds are the ones the plan reads, so the two agree):
    - the owner's pause, for every role and every bead, and when the pause is written and cannot be read. What a session already holds goes on. Way through: the owner resumes.
    - a stopped area, for a bead that names it or builds there, and a red main, for what builds the product (a story, what is under one, a `bug` or `security` bead); a story whose criteria changed since ready, whose surface is unknown or whose reality check has no planned script; an assumption that is refuted, not yet observed or not acknowledged. A stop holds starts: work in progress goes on and may change hands, and so do its holder's own blocked bead and what is under a story its taker has in progress. Not held: any repair, whichever failure it repairs (a valid `fixes:` or `finding:`, an `a3:` naming an open A3, and what is under them; the failed story's own work in its area), a design change the Product Manager takes, `spike`, `docs`, `phase-review` and `drift` beads, beads already merged or beyond, and a check of shipped work the Reality Checker takes. Way through: the command that lifts the hold, which the refusal gives the Delivery Manager.
    - a red pull request of the session that would take the work, by a claim, a start (`--status in_progress`) or its own name as assignee ("A red pull request is its author's first work", under the watchdog), asked of GitHub at the claim. Not held: any repair, the beads a red pull request names, anything where the pull request is held for the owner's approval and nothing else failed, the session's own blocked beads and what is under a story it has in progress. The Delivery Manager may still assign work to that role; it starts it once the pull request is green. Way through: green checks, the pull request closed, or its bead handed to somebody else or taken over by the Delivery Manager. When GitHub gives no answer the claim goes ahead, and that is said.
    - another instance's live claim, which is not released or closed either: live while the holder moved within `budget.staleness_hours`, or its session waits in `watch.js` or on a usage limit. Where the holder's transcript is on this host, it and the time the work was started are read; elsewhere the bead's last update is, and `bd` names no author, so a note somebody else wrote counts as a move. Release a dead claim with its note in one command: `bd update <id> --append-notes "<why>" --status open`. The Delivery Manager may do all three.

    `bd create --parent` copies the parent's labels, `story` with them: a bead under a story that names no `story_file` is read as work under it, here, at its close and in the plan.

    Waves, budget and new areas stay warnings. The ids have to be written out, as for a close, so `bd ready --claim` and `bd close --claim-next` are refused. The gate reads the whole tracker in one `bd list` and answers from it, so its size costs no more reads. A short id (`8yno.5`) is the bead `bd` takes it for; what the list cannot place is asked of `bd` by itself, and an id that fits several counts as not read. When bd, GitHub or the facts cannot be read in 9 seconds (14 for a close), the command goes ahead: it can be taken back. It is not silent: the session is told in one line what was not checked and why (no time, or what `bd` or GitHub answered, such as a `gh` that is not signed in while no build state is recorded), and it is recorded in the warnings ledger (kind `unchecked`), which `plan.js select` and the team status list until the Delivery Manager acknowledges it. The pause does not need bd.
  - *A stop passed over.* A turn that heard words of the owner's that may ask for a stop (a short list of verbs, coarse on purpose:
    `owner-words.js mayStop`) and did nothing about them comes back once for each message, with three ways on: carry the stop
    out (a role that may not: send it to the Chief of Staff), ask with the question box, or go on because it was not about stopping the
    team. It holds and marks nothing. A turn that carried a stop out and did not tell the owner comes back once too.
  - *Answer.* A turn that a peer's message started and that asks something, ending with no `SendMessage` to that peer, comes back once. The watchdog's wake, a subagent's hand-back and a message that is itself an answer ask for nothing.
  - *Link.* A final message that asks something of the owner in another role's chat, with no link for that chat, comes back once with the exact link to add,
    `[role@project](https://claude.ai/code/...)` (`hooks/scripts/owner-link.js`). Looked for: the chat by its name (`delivery-lead@ex`) or its role ("the Delivery Manager's chat", "its own chat"), in
    a line that itself asks ("waits for your yes"), of this project or, for the Chief of Staff, of a product it serves. Each chat needs its own link. An item that names no chat is not caught. A
    wrong link is worse than none, so nothing is said when it is not sure which session is meant: when several projects have the role, the line has to name the product as it is said
    ("Delivery plugin" for `delivery-plugin-planning`) or a word of its name right before the role, and, unless it is labelled with it, hold no word of another's. The owner queue is not read. Only the link of a session seen
    running now is handed over, and a message that has a link for that chat already is not returned, even when that link is an old one. A message to another agent (`SendMessage`), a report that
    does not speak to the owner as "you", a quoted line and what is over ("your yes reached ...") pass, as does anything that cannot be read. It reads English wording, so an unusual one can slip
    through. The whole check has 4 seconds and lists the open sessions only when a chat is found. A turn comes back once for all these checks together.
    A session that is no team role (one the owner opened themselves, for instance) has no link the plugin knows.
  - When the gate cannot run (a crash, a time-out, something unreadable), a merge is refused with the command to run instead and everything else goes ahead, told and recorded as above with the role and the ids the command names; at the limit the gate's `gh` or `bd` is stopped with it. A command over 131,072 characters is not read: it is refused when it names a merge. The stub always exits 0. It judges nothing else: no kill, no `systemctl`, no settings, no plugin install or removal.
  - Not seen: a command word held in a variable (`$GH pr merge`), an alias or a function, a script file or another interpreter's code (`python -c`, `node -e`), `find -exec`, `ssh`, a here-string, a here-document given to a whole group or loop that holds a shell, a script that reaches a shell another way (text that `printf` builds from its format and pipes to `bash`; `bash /dev/stdin <<E`; `source /dev/stdin <<E`; `. <(echo ...)`), a git alias, `GIT_DIR=` before a push, a branch written through GitHub's own API, `bd batch`, `bd sql`, `bd create --assignee`, `bd defer`. A folder the owner has not trusted, or whose settings were edited, runs no hook. Branch protection on GitHub is what holds against those.
  - Existing folders get it at the next prepare: `upgrade-teams.js` prepares every folder on the host, and `start.js --migrate` names one without it. Until then a folder works as before.
- **`/delivery:team`** compares the roster with the manifest (live, stale, missing, wrong model),
  warns when bd cannot find a database, and counts operator entries not yet pushed, inputs waiting
  for a record and inferred answers waiting for ratification. `/delivery:team join` confirms a
  freshly started role session and reports it to the Chief of Staff.
- **`/delivery:materialise <initiative>`** turns `roadmap.md`, the stories and the architecture
  spikes into beads: one epic per phase chained by a phase-review bead, one task per story, one task
  per spike blocking what it derisks. Deterministic ids (`<prefix>-<initiative>-ph<N>`,
  `<prefix>-<story id>`, `<prefix>-<initiative>-spike-<key>`), idempotent, never touches closed
  beads; `--check` reports drift. It also writes `.delivery/team/denylist.txt`. A story already
  tracked by a bead of its own is mapped to that bead instead of getting a second. A bead tracks the
  story when its metadata has `roadmap_ref` `<initiative>/<story id>`, or `story` equal to the story
  id with a `roadmap_ref` in the same initiative (what materialise writes, its `roadmap_ref` then
  being `<initiative>/roadmap.md@<sha> phase <n>`, so a renamed story file still maps), or
  `story_file` equal to the story's file. A closed one is skipped. An open one gets the roadmap
  metadata and the managed `size-*` and `wave-*` labels (so a large story is costed and staffed as
  large), and keeps its own title, parent, type and other labels (a bug stays a bug, under its own
  parent). It is not marked as materialise's own bead: materialise records on it, in
  `materialise_deps`, the dependencies it gave it, and removes only those when the plan drops them,
  so a dependency someone else gave it stays. A dependency the plan put on one of materialise's own
  beads toward a mapped bead goes when the plan drops it, and `--check` reports the same. A mapped bead
  is marked `materialise_mapped: <initiative>`, and keeps the mark, its `materialise_deps` and the
  dependencies they name if it stops being mapped (its story leaves the plan, or another bead takes it):
  materialise no longer changes that bead, so those dependencies stay until someone removes them, the
  record saying which they are; a dependency from materialise's own beads toward it still goes when the
  plan drops it. materialise writes a bead's metadata by copying in what the bead holds, since `bd`
  replaces a bead's metadata on `--metadata`. Both keys are gate fields only materialise may set. The plan's dependencies and the story's reality-check script go to it, and each
  mapping is printed (`map <planned> -> <bead>` in a dry run). Two beads naming one story is a
  warning, and the open one is used; so is a bead naming a story whose planned bead already exists.
- **Runners.** A builder's manifest entry names its runner: `superpowers`, `attractor` or `plain`.
  Delivery plans, dispatches and reviews; the runner builds.
- **Spikes are standing work**: the Spike Researcher claims `spike` beads and records answers in the bead and the ADR or roadmap they gate; in a team without one, builders take spike beads first (`bd ready --label spike`).

### Lanes

Each role file declares `lane_writes` and `lane_bash` (command groups from `hooks/lane-groups.json`). No hook judges a command or a write against them: a lane is what the brief asks, and `prepare-role.js` turns the listed commands into allow rules so they do not prompt. `hooks/scripts/lane.js` and `bd-guard.js` still hold the old checks as functions no session runs (the role gate reads command lines with them, and judges only merges, pushes to the default branch, claims, and closes). What does hold: the native deny and allow rules `prepare-role.js` writes into each role's `settings.local.json` (the permission settings), the role gate, and the checks scripts make when they are run. Everything else a brief says about lanes is a rule the role keeps itself.

### Plan text and the product repository

No hook or script scans what a role writes to the product repository for plan text. Keeping plans out of
it is a rule: the team rules give it to every role, and the Product Manager owns what of the plan may be
public. The one durable control is a scan on the product remote, which you add yourself; for example, a
workflow that fails a push whose commit messages carry a plan phrase:

```yaml
# .github/workflows/denylist.yml — fails a push whose commit messages carry a plan phrase.
# DENYLIST holds the lines of the project repo's .delivery/team/denylist.txt (a repository secret).
on: [push, pull_request]
jobs:
  denylist:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - env: { DENYLIST: "${{ secrets.DENYLIST }}" }
        run: |
          printf '%s\n' "$DENYLIST" | grep -v '^\s*$' > /tmp/denylist.txt
          base="${{ github.event.before || github.event.pull_request.base.sha }}"
          git log --format=%B "${base}..HEAD" > /tmp/messages.txt || git log -n 50 --format=%B > /tmp/messages.txt
          if grep -i -F -f /tmp/denylist.txt /tmp/messages.txt || grep -F '.delivery/' /tmp/messages.txt; then
            echo "plan text in commit messages"; exit 1
          fi
```

### The typed judge

An optional, advisory model that answers catalogued gate questions with a typed answer (a
probability, or one of a fixed set of options with a confidence). It is off unless the manifest
has a `judge` block and the key variable is set in the session's environment:

```json
"judge": { "provider": "typesafe", "model": "jev-latest", "key_env": "TYPESAFE_API_KEY", "block_threshold": 0.8, "warn_threshold": 0.5 }
```

`provider` is `typesafe` (TypeSafe Jev) or `none`. `key_env` must be `TYPESAFE_API_KEY` or another
`TYPESAFE_*` variable, so a manifest edit cannot turn another secret into the bearer token. The key
is read from the environment only, sent only as the `Authorization` header to
`https://api.typesafe.ai/v1/systemone`, and never logged. The manifest cannot change the endpoint; the
only override is the `DELIVERY_JUDGE_ENDPOINT` environment variable, accepted for a loopback address
only (the tests' fake provider). Gateways are not supported yet. Unknown keys are ignored with a
warning. `block_threshold` must be 0.5 to 0.95 and `warn_threshold` 0.2 to `block_threshold`; out of range,
the judge stays off and each script goes on without it. `judge.js` reads the configuration only from the project of the session's role marker (or,
outside a role, `DELIVERY_PROJECT_ROOT`); it takes no `--project`.

The catalogue is `judge/questions.json`, versioned per question:

| Question | Type | Used by | Mode |
|---|---|---|---|
| `relay_request` v1.2 | probability | `judge.js ask`, run by the role | advisory: a probability (below) |
| `divergence` v2 | none, minor, serious | the done check (`evidence.js`) | warn-only until re-measured on real gate summaries |
| `shippable_unit` v2 | yes, partial, no | the ready check (`ready.js`) | advisory: a warning at most |
| `builds_on_verified` v2 | strongly, partly, new area | library and CLI only for now | advisory |
| `is_fix` v1 | probability | library and CLI only for now | advisory (a probability, not the yes/no choice first planned) |
| `orders_owner` v1 | probability | `judge.js ask`, run by the role | advisory: a probability only |
| `tone_violation` v1 | none, justifying, condescending, therapeutic | `judge.js ask` | warn-only |
| `jargon` v1 | probability | `judge.js ask`, when the id rule finds nothing | warn-only, at 0.8 |
| `goal_instruction` v1 | probability | `goal.js set`, free-text path only, off (`goal.free_text`) | not measured; the confirmed question is the only path until it is |

- **Tool:** `node ${CLAUDE_PLUGIN_ROOT}/scripts/judge.js ask <question-id> --state <file|->` prints the
  typed result as JSON (exit 0 answered, 3 skipped or failed, with the reason); `judge.js questions`
  lists the catalogue; `judge.js stats` summarises the log. Any role can run it, so
  once the judge is enabled any role can send up to 16,000 characters of filtered text to the provider
  through it; such calls are logged with gate `cli`.
- **Relay check:** with the judge on, a role can ask `relay_request` of `judge.js ask` about a message it
  is about to send and reads the probability itself. No hook reads a final message. The answer is advice
  to the role that asked. The rule that combines the judge with the regex detector (`hooks/scripts/relay-guard.js`)
  is not run in any session.
- **What is sent:** only the question's declared state fields. A best-effort pattern filter refuses the
  call locally when a declared field (names and values, nested objects flattened) looks like a token,
  key, credential, id, email, URL, path, IP address or phone number, contains the key's own value, or
  matches `.delivery/team/denylist.txt` (a denylist that exists but cannot be read refuses every call).
  The result names the field and the kind, never the value. States over 16,000 characters are refused.
  Names and other personal data are not reliably detected: send only the declared minimum.
- **The log:** each call is one advisory line in `.delivery/judge/<date>.ndjson` (gitignored): question,
  version, model, answer, probabilities, latency, tokens, the gate, how many undeclared fields were
  dropped, and a sha256 of the state sent, not the state. `judge.js stats` reports calls, latency
  p50/p95, tokens and the share at or above each threshold per question.
  Agreement with later outcomes and blocks overridden as wrong are not tracked yet.
- **Advisory:** an operator record or a customer-surface evidence row always decides over the judge;
  the judge's answer is evidence for a gate, never the proof. A malformed answer (a probability outside
  0 to 1, an undeclared option, no confidence) is an error, never a "no".
- **What the numbers are worth:** the J1 probe had 10 relay cases and 5 for each other question, all
  written by someone who knew the labels; 10 of 10 has a 95% lower bound of about 72%. The
  role-neutral v1.1 wording was re-checked live on the same 10 relay cases; Product Manager messages
  are not measured. v1.2 names telling and granting in another session among the acts asked about, and
  is not yet re-measured live. `divergence` is re-measured on real gate summaries (about 10, at least 3 minor)
  before it may ever block.
- **Live check:** `node ${CLAUDE_PLUGIN_ROOT}/scripts/judge-smoke.js` (opt-in, not in the test suite)
  sends the 12 labelled relay cases in `judge/smoke-relay-cases.json` (R11 is the incident where the
  owner was sent into the Staffing session to grant an edit, R12 a session named only as information) and
  fails below 11 of 12 or when any yes case scores under 0.5;
  `judge-smoke.js --set message` sends the 30 owner-message cases in `judge/smoke-message-cases.json`
  and prints, per question, the score and any wrong answer at or above 0.8. A question may block only at
  9 of 10 or better with no such wrong answer. Measured once (0.23.0, jev-1.13.0): `orders_owner` 10/10
  (yes 0.79 to 0.90, no 0.06 to 0.14), `tone_violation` 8/10 (two condescending messages called
  justifying), `jargon` 8/10 at 0.5 (negatives up to 0.62, so it warns at 0.8). On the same cases the
  word rules find an order in all 5 order cases and in none of the 5 others, and ids in all 5 jargon
  cases and none of the plain ones. The same caveat applies: 10 cases, labelled by someone who knew
  them, from one team's Chief of Staff.

### Bead discipline

Nobody but the Delivery Manager takes, releases or closes a live claim of someone else: the role gate
refuses it. The rest are rules the roles keep, and nothing refuses the `bd` command that breaks one. Bead structure (top-level
creates, re-parenting, dependencies, deletes, labels on beads you do not hold) changes only
through the Delivery Manager, and so do the `state-*` labels and the gate fields (`ready_hash`,
`deployed_sha`). The role gate also refuses closing a story, or labelling it `state-verified`, without
its evidence, and claiming a bead that is held ("The role gate"). Nothing reminds a session that holds a claim and left no note in it. `bd close` no longer checks a reason prefix: a story
closes on evidence rows (below). These are discipline aids for cooperative agents.

**A push into the shared project folder is refused.** Where a project has no remote, the role clones push
straight into that folder. Git allows that once `git config receive.denyCurrentBranch updateInstead` is set
there (whoever sets the project up does that; no tool of the plugin does). By itself git then takes a push
only while no tracked file there is modified, and the plugin's own records (warnings, evidence rows, plans)
are modified there most of the time. So `prepare-role.js`, which set-up and every upgrade run, puts git's
`push-to-checkout` hook in the folder git takes its hooks from (`.beads/hooks` once `bd` is set up). With it
a push updates only the files it changes and leaves every other modified or staged file as it is. It refuses,
in one line starting "refused by the shared project folder", a push that changes a file somebody has modified
there (it names the file and says to ask the team whose edit it is first, then to have it committed there, pull, and push again) and a push that lacks commits the folder has
(pull, push again). When a tool commits there while a push arrives, that push is refused, and the files it had
already written are taken out at once or by the next push. A staged change that is exactly what the refused push
brought is taken out too: its content is in the pusher's commit. When a file of that push has been edited or deleted there since, or
somebody has staged another file just as that push had it, nothing is taken out, and a push that changes one of its files is refused in a line that names the file and the refused push.
A `push-to-checkout` hook that is not the plugin's is never replaced; the preparation
warns that it is there, and so it does when `core.hooksPath` is a relative path, which git does not find when a push arrives (it prints the command that sets it whole). The records stay uncommitted in that folder until somebody commits them there.
When an evidence file there does not hold the row its bead recorded last (rows were lost, or another host
recorded them), `evidence.js` adds nothing to it and says so: bring or restore the file with that row, or move it aside and record every check again.

**The same push is refused with "Working directory has unstaged changes".** That is git without the hook: a
project not yet upgraded to 0.65.28, or a hooks folder outside the project. One file is always modified then:
`bd init` commits `.beads/interactions.jsonl`, a local log that `bd` writes on every close.
`start.js` stops tracking that log when it sets a project up; a project set up before 0.65.26 still tracks it.
See what is modified with `git status` in that folder. When it is only that log, stop tracking it there,
once and with nothing else staged; the file and its lines stay, and `bd` keeps writing it:

```
printf '\n/interactions.jsonl\n' >> .beads/.gitignore
git rm --cached .beads/interactions.jsonl
git add .beads/.gitignore
git commit -m "beads: keep the local interactions log out of git"
```

Each clone then pulls before it pushes. Any other modified file is somebody's work: commit it or ask
whose it is, never discard it. A project whose clones push to a separate remote is not refused for this.

### Ready and done gates

Gates keep work flowing. Each check has one of three levels:

- **Block: authority.** Who may do what. Only the Delivery Manager acknowledges warnings, records a
  story as ready, sets states, waives and cuts; evidence rows come from the Delivery Manager or the
  Reality Checker (only through `reality-check.js run-record`), never from an author of the story. A
  criterion a reality check verifies (its probe says `by: reality-check`, or its surface is not
  scriptable) counts only from the Reality Checker's row, or from a Delivery Manager row that cites a
  verified owner record (`evidence.js add ... --record dec-...`); any other row is a side arm. The scripts take the role from the
  session's role marker and refuse every write without one (they fail closed). Only the Delivery Manager sets
  (a rule each role keeps: nothing refuses a plain `bd` call by anyone else): the `story` and `state-*` labels, `--set-labels`, the gate fields
  (`ready_hash`, `record_from`, `deployed_sha`, `authors`, `story_file`, `surface`, `area`, `roadmap_ref` and the
  rest), releasing or reassigning a claimed story (while the claim is live the role gate refuses it to anyone else), and
  `bd batch`, `bd sql` other than a read, and `bd vc` and `bd federation` other than their status reads. The one label
  the role gate judges is `state-verified`, on a story.
  Nothing stamps `metadata.authors` at a claim or an assignment.
- **Block on divergence.** Only a checkable fact that opens a serious divergence from what was
  agreed: **D1** the agreed criteria or requirements changed (or were deleted) since the story was
  made ready, checked by the plan (the story is not offered), at claim and at close, or a child bead names a criterion its story does not
  have; **D2** a story or an evidence row names a surface, or a tuple, that is not the one in
  `surface.json`; **D3** a close in any form (`bd close` and its alias `bd done`, `bd update --status closed`,
  `duplicate`, `supersede`, `bd gate resolve`) of a story without a counting pass row per criterion, a waiver recorded after the deploy (but for the renewal below), or an
  evidence file edited by hand; the role gate refuses that close, and the claim of a story under D1 or D2. The refusal is two lines: what and why, then the command for the
  Delivery Manager, or for anyone else "message the Delivery Manager".
- **Warn and record.** Everything else, including D5 for now. More than `budget.max_unverified`
  (default 2) merged-but-unverified stories in an area, open or closed, is marked in `/delivery:team`;
  it holds nothing, and the plan still offers stories there.

**The warnings ledger.** `.delivery/warnings/<instance>.ndjson` in the project repo, one file per
instance (a session with no role writes `local-<host hash>.ndjson`), so sessions on different hosts
never write the same file. What the watchdog job says of the project's folder on this host is in
`.delivery/watchdog/warnings.ndjson`, outside git, and is listed with the others. Append-only: `{type: "warning", id: "w-<instance>-<time><random>", kind,
rule, bead, detail, raised_by, at}`, and an acknowledgement is a second row
`{type: "ack", id, acked_by, acked_at, reason}`. An open warning with the same kind, bead and detail
is not repeated; the check and the append run under a lock file, so parallel runs do not duplicate a
finding. `node ${CLAUDE_PLUGIN_ROOT}/scripts/warnings.js list [--open|--overdue] [--json]` shows them
with counts per kind; `warnings.js ack <w-id> --reason '...'` is the Delivery Manager's.
`/delivery:team` prints warnings open longer than 24 h first, then the counts and the story states.
A plain `bd update --claim` records and prints no warning; it is refused or it goes ahead.

**The customer surface.** `.delivery/initiatives/<slug>/surface.json`, written in
`/delivery:architecture` from `templates/surface.json`: `owner_record`, and `surfaces[]` each with
`id`, `host`, `app`, `mode`, `install_artifact`, `scriptable` (true or false) and `size_budgets`
(names to numbers). `node ${CLAUDE_PLUGIN_ROOT}/scripts/surface.js check <slug>` validates it.
Materialise stamps `surface` (the story's `surface:`, else the only one declared) and `area` (the
story's `area:`, else its epic) on each story bead, along with `story_file`, which marks the bead as
a story whatever its labels. A story with no declared surface (no `surface.json`, or several and none
named) is not locked out: its evidence counts without the surface check and the close records a
`no-surface` warning. The ready check asks what a customer sees (missing surface, mechanism wording,
probe lines, measurement plan, shippable unit) only of a story with a customer surface: one it or its
bead names, or its initiative's `surface.json`, a broken one included.

**The ready gate.** The story template has `Owner's ask` (quoted, with the `dec-` id when there is
one), `Customer surface`, `Acceptance criteria` as outcomes the customer sees on the surface, each
with one `Probe:` line (`what is observed; where: <surface>; by: test | reality-check`), a
`Measurement plan` table (signal, a numeric threshold, where) and `Shippable unit`. A criterion line
that still holds a template `<placeholder>` does not count; angle brackets inside a code span (`bd update <a bead>`) are part of a command and do not make it a placeholder. `node ${CLAUDE_PLUGIN_ROOT}/scripts/ready.js <bead>`
(or `--story <file> --initiative <slug>` before materialise) reports each missing piece, a criterion
with no outcome verb (sees, shows, reads, finds, completes: a word rule), and a `test` probe for a
surface that is not scriptable (it needs a reality check, below); it
writes nothing. `ready.js <bead> --record` stamps the hash of the criteria and the `requirements`,
records what is still wrong as warnings and resolves the ready warnings it no longer finds;
re-recording changed criteria needs `--owner-record <dec-...>` that `operator.js verify` accepts and
drops an earlier `state-verified`. A plain `bd update --claim` is refused only for changed criteria, an
unknown surface, no planned reality check, or missing answers on a story never made ready ("The three answers"), not for the rest of this check. With the typed judge on, `shippable_unit` is asked too; a `partial` or
`no` is a warning, never a block.

Both forms of the ready check also print the map's answer for the story's files at the product's HEAD: the capabilities that may be changed (not certain, since a story names files and not lines), the shared code named, and the files not in the commit yet. What uses them is not shown. Where the map cannot judge a file (its name fits several files, no capability claims it, or it is outside what the list accounts for, or it is a shared brief whose changed words name no command, as every shared brief a story names is, since a story has no words of it), the answer names it under "not judged" and says "cannot tell" where it would say "none"; the push check does the same. Where the changed words of a brief or a role row name capabilities that are not edited, the push check lists them and says "cannot tell" too. Where the map gives no answer it says so, and it never makes a story not ready.

**Evidence and the done gate.** `node ${CLAUDE_PLUGIN_ROOT}/scripts/evidence.js add <bead> --criterion <n>
--result pass|fail --surface <id> --sha <deployed sha> [--run <ref>] [--host|--app|--mode <observed>]`
appends `ev-<bead>-<n>` rows to `.delivery/evidence/<bead>.ndjson` with the writer's role, actor,
time and the criterion's own hash. Files rather than bead notes: notes are free text any role can
append to, while a row here is structured, append-only and readable by the role gate without bd. Each row
carries `seq` and a hash of the line before it, and evidence.js records the chain head (row count and
the last line's hash) in the bead's `evidence_head`, so an edited, inserted, deleted or appended line,
the last one included, refuses the close. Before a row is appended the bead is told of it (`evidence_pending`); the row
is appended even where that write fails, so no result is lost. A recorded head that is behind only the row so announced, with the recorded row
still in place, does not refuse, and the next `evidence.js` command that writes to the bead records it. Where the tracker takes neither write, the head stays behind rows nothing
announced: checks refuse, as for a change by hand, until the next row written there records the head. Appends take a
per-bead lock that a running writer keeps, so two writers never fork the chain. A row
counts for a criterion when it is a pass, for that criterion's current wording, on the story's
surface and tuple, on the deployed sha (case-insensitive; a prefix of 7 or more characters matches),
recorded after that deploy, by a role and an actor that are not among the story's authors, and, for a
criterion a reality check verifies, from that check (or on the owner's record). Of the rows that would
count, the latest decides: a fail after a pass un-verifies the story. Anything
else is a side arm or does not count. A waiver counts when recorded before the deploy and a cut counts at all only while its owner record
still verifies: the gate re-runs `operator.js verify` on it. Where the owner replaced the decision behind such a waiver, `evidence.js waive`
takes the record that replaced it (the last one, when that was replaced too) after the deploy as well, if it names the item; a
decision that was taken back is not renewed. `evidence.js check <bead>` reports the gate without changing anything.

**The owner's line about a sprint.** Recording a deploy or a cut of a sprint item prints one plain line for the
owner: the changes now installed that they have not heard of, and how many are still to be installed, or that the
sprint is finished. It names items by their plain name, holds no ids, and comes with the address of the Chief of
Staff who serves the team. The Delivery Manager sends it and marks it with the `evidence.js told ...` command
printed; until then it comes again. After closing an item with `bd close`, `evidence.js sprint-line <item>` prints
what is untold. Nothing is printed for work outside a sprint or while the owner has the team paused. The mark is
the item's `sprint_line` metadata. A line that says the sprint is finished starts with that, and comes with a second
line that tells the Chief of Staff to pass it on word for word. A line printed and not marked sent 30 minutes later is
raised to the Delivery Manager by the watchdog. A Chief of Staff that serves a product from another project prints and
marks its lines with `--project <product root>`. For this plugin's own product the recorded
deploy is the merge, so a change is installed only once every role folder of every team this host lists has a version
that holds it. Until then the line says it is merged and installs by itself within the hour (on a machine held on one
version, that it is not installed while held), the sprint is not said to
be finished, and the watchdog raises the installed line when the version is on. Other products go by their deploy
record.

**States.** `evidence.js state <bead> merged --pr <n>` and `evidence.js state <bead> deployed --sha
<sha> [--version <v>]` set `state-merged` and `state-deployed` (and `deployed_sha`, `deployed_at`, and
`deployed_version`, the version string the surface shows for that build); `state-verified`
follows the rows, set when every criterion counts and removed when they no longer do (a new sha, a
re-recorded criterion). Status words in the briefs come from these states and the `ev-` ids, never
from a session's say-so; closed is not verified, so team status counts closed stories by their states.
A merge or deploy is not recorded on a group (an epic) with open items under it: it is refused and names them, since
the mark belongs on the item that shipped. A review request for an item under a group names the group, and
`merge-gate.js merged` marks and hands over the request's items under it instead. A group marked before this is asked
for no criteria, no deploy and no check.

A label counts only with its record, because `bd` copies a parent's labels onto a new child and anyone
can add one by hand: `state-merged` with the pull request and its commit (`merged_pr`, `merged_sha`; a
bead merged before those commits were kept counts by its `merged_at`), `state-deployed` with
`deployed_sha`, `state-verified` with what the done gate asks: for every criterion a passing evidence row
at that sha, or a waiver. A closed story is judged on what it was closed with, so a criterion added to its
file later does not reopen it. That is read from the scope recorded when it was made ready or pinned
(`ready_hash`, `criteria_hash`): a closed story with neither is judged on its file as it is now. Evidence files stay on the host that wrote them where the project has a
remote; on another host the head recorded on the bead (`evidence_head`) stands for them. A label
without its record is shown as "labelled merged, no record", counts as nothing, and opens no later step;
one with some of the evidence reads "labelled verified, evidence incomplete", and `evidence.js check <bead>`
says which criterion lacks what. Team status lists such stories under "Not proven". To repair one, record what happened: `merge-gate.js
merged <pr>`, or `evidence.js state <bead> merged --pr <n> --sha <commit>` where no merge is recorded.
`merged` with neither a recorded merge nor `--sha` is refused. A label that is simply wrong is taken off
(`bd update <bead> --remove-label state-merged`).
Taking it off does not undo a merge: where an item records one (`merged_pr` with `merged_at`), the
capability map's requirements and asks, the products view and the briefing still say merged, or live when its recorded
deploy is not older, even with no state label. Such an item also waits on evidence with the
Delivery Manager, not with its holder. The gates, claims and counts read the labelled state only.

**Reality checks (R-33).** A customer surface no test reaches is checked by an agent with browser
control or computer use, by script, never by the owner. `node ${CLAUDE_PLUGIN_ROOT}/scripts/reality-check.js plan <bead> [--attempts <n>] [--minutes <n>]`
(the Delivery Manager) writes `.delivery/reality-checks/<bead>.json` in the format of
`templates/reality-check.json`: the surface tuple (host, app, mode, install artifact), the test
account by name (from `surface.json` `test_account`; never a secret; a sign-in is an owner-queue
step), the artifact under test (the deployed sha and the version string to read on screen, from
`version_on_screen`), setup steps that confirm the app, mode and version, one step group per criterion
whose probe says `by: reality-check` (every criterion on a surface that is not scriptable; a bead with
no story file, such as a bug fix, is planned from the criteria it states itself: `metadata.criteria`,
else its description's `Done when:` paragraph split at `(1)` `(2)` or `(a)` `(b)`, each checked by the
Reality Checker, on the initiative and surface its metadata names (`initiative`, `surface`) or its
parent's; the last item ends at its first sentence (a full stop after e.g., i.e., etc. or vs. ends
none) or at `Depends on` / `Related:`; those criteria are pinned by their hash, `metadata.criteria_hash`,
by the first plan or at the deploy, and never again by a plan after the deploy; a criterion cut after
that, or one the check script or an evidence row still names, is a D1 drift that keeps the bead
unverified, and a plan or deploy that would pin the cut list is refused; a deliberate change after the
deploy is `plan <bead> --owner-record dec-...`, verified as `ready.js` verifies one, which re-pins the
criteria and voids every evidence row recorded before it, and counts only while that record still
verifies; every deploy, again or first, refuses on drift and plans no script from the cut list; a
pinned bead that is later given a `story_file` keeps its pin until that story is made ready under the
owner's record after the pin, `ready.js <bead> --record --owner-record dec-...`, which voids the rows
before it), each step
with an action, the expected observation and what to capture (screenshot, page text, log), a pass
rule per criterion, and a cap (attempts, default 2, and minutes, default 30). Scripts live in the
shared project checkout (the project root every role's marker names), which `run-record` reads; no
role edits them by hand (a rule; nothing refuses it). The Delivery Manager edits one with `reality-check.js refine <bead>
[--criterion <n> (--step <k> | --add-step) | --setup <k>] [--action ..] [--expect ..] [--capture a,b]
[--pass-rule ..] [--account <name>] [--read-on-screen ..] [--precondition <o-id>]` (an account that
looks like a secret is refused). A refined group is kept on re-plan while its criterion's wording is
unchanged. Once the story is deployed, plan also creates
one child bead per deployed sha (`<bead>-rc-<sha7>`, label `reality-check`, not a story) for the
Reality Checker, which claims it from `bd ready --label reality-check`. The checker saves captures
under `.delivery/evidence/artifacts/<bead>/` in its own project clone or in the
shared checkout; `run-record` checks the real path stays inside one of those (no `..`, no symlink
out), copies the capture into the shared checkout's directory and records that path, so every reader
finds it. It records each criterion with
`reality-check.js run-record <bead> --criterion <n> --result pass|fail --artifact <path>
--observed-version <v> [--host|--app|--mode|--install-artifact <observed>]`. It refuses a version on
screen that is neither the deployed sha nor the deployed version, a capture that is missing or
outside those directories, a capture whose bytes already back a row for another bead, criterion or
sha, a criterion not in the script or reworded since it was planned, a script planned for another
deploy, and a run past the cap (runs on the wrong surface do not count against it); a second run
after a fail on the same sha is a `reality-retry` warning. The observed tuple is the script's (what
was set up) unless the checker says otherwise, so a surface declaration changed after planning makes
the run a side arm. `deployed_version`, `evidence_head` and `evidence_pending` are gate fields only the Delivery Manager's
scripts write. The row goes
through `evidence.js` with `via: reality-check`, the observed version and the capture's path and hash,
so the tuple and sha rules above apply: a run on Codex mode for a plain-chat surface is a side arm. A
counting fail raises the andon (the mechanical pause below) with no owner step. `/delivery:team`
lists the open reality checks. The run's minutes cap is the checker's brief, not yet measured by the
script.

**Where a check ran.** Every new evidence row holds `machine`, `ran` and `planned_as`, and `evidence.js check`
says them beside each result. A row written by `verify-run.js` names the checker's machine (the host name
`team.json` gives that role) and what ran: `checkout of <commit>`, `installed <version>, commit <sha>`, both, or
neither. Which of these the check is about is declared with the step, `reality-check.js refine ...
--planned-as checkout|installed|both|neither` (`"planned_as"` in a `--from` file); a new command is declared
again. For a step declared `installed` or `both`, a runner whose own copy is at another commit than the deployed
one records nothing and uses up no try: update and restart an older copy, or record the deploy again at what is
live now (never at an older commit), and every criterion is checked again. "Installed" means this plugin only where
the product checked is the one that makes it; for another product it reads `not known`. What cannot
be told reads `not known`; rows from before read `where it ran: not recorded` and count as before. A row recorded by
hand (no runner made it) says `recorded by hand on this machine (<host>)`, the host `team.json` names for whoever
recorded it, which is not a claim about where the step ran; with no host named there it says that, and for whom.

**Command-line surfaces.** A surface declared with `"command_line": true` (a CLI, a library, a service
driven by commands) has no screen, so the Reality Checker checks it with
`verify-run.js run <bead> --criterion <n>` (the Reality Checker's only: the script refuses every other role).
The Delivery Manager puts the command in the script step with `reality-check.js refine <bead>
--criterion <n> --step <k> --command '<shell command>' [--match '<what stdout must show>' [--literal|--regex]
[--sample '<output>']]`, or, for
commands that hold quotes, from a JSON file with `reality-check.js refine <bead> --from <file>`, where the
file is `{"<criterion>": {"command": ..., "match": ..., "match_mode": "literal"|"regex", "sample": ...,
"step": <k, default 1>, "as_role": <bool>, "dry_run": <bool>, "dry_run_why": "<reason>"}}`;
the whole file is checked (known criteria and steps, known keys, each `match` in its mode) before anything
is written. **A match is literal text unless it is marked a pattern.** `--literal` (`"match_mode":
"literal"`) finds it as written; `--regex` (`"match_mode": "regex"`) reads it as a regular expression,
which must parse. A match with no mode and no regex characters is literal. One that holds a regex
character (`\ ^ $ . * + ? ( ) [ ] { } |`) is refused until the refine says which it is, and the refusal
names both forms: the text with `--literal`, or the escaped pattern with `--regex`. Text with parentheses
read as a pattern makes a group, so the line it names never matches and a passing run is recorded as a
fail. `--sample` (`"sample"`) is output the step is meant to print: a match not found in it, in its mode,
is refused, so a match naming text the output never shows is caught before a run. The refine's output
names each match's mode (`match (literal): ...` or `match (regex): /.../`), and so does the run's capture.
`verify-run.js` reads the match in the mode stored with the step; a step refined before modes passes when
its text is found as written or its pattern matches, so regex characters in it cannot fail a passing run
and the patterns already stored keep working. A pattern holds when it matches the whole of stdout or,
when it starts with `^`, one non-blank line by itself: `^0$` means "some line is 0", not "stdout is 0"
(for that, check the whole in the command). A pattern with a negative lookaround, a negated class (`[^`,
`\S`, `\D`, `\W`) or a line break is read against the whole only, and a `$` with no `^` before it is the
end of stdout. Refine says which for an anchored pattern. Each new command is checked without being run (refine runs no product code): it refuses, and
saves nothing, a command whose `DELIVERY_TEST_FILES` names a path that is not a file under the plugin
root (a relative path counts only after a `cd` that says where it runs; otherwise name it
`${DELIVERY_PLUGIN_ROOT}/...`); with `--from`, one refused command keeps every other one in the file from
being applied, and `--unchecked '<why>'` saves it anyway and keeps the reason on the steps that had the
problem. A command that ends in a pipe is a warning: its exit is then the last command's alone, so a pass
rests on the match. So is a command that hands a plugin script's exit to `&&` at top level (`node
.../team-status.js ... && echo MARK`, `node delivery.js ... && ...`, and the same through an assignment
`R=$(node ...) && ...`, a `( )` subshell or a `{ ...; }` group, which exit as the script did): a step passes only on exit 0 with
its match found, so any non-zero exit of the script (`team-status.js` exits 1 on roster drift) skips what
follows and fails the step before the match is looked for. The warning names the script and the safe
form, which captures the output and its exit and decides on the match:
`R=$(node "${DELIVERY_PLUGIN_ROOT}/scripts/team-status.js" <root> 2>&1); RC=$?; echo "$R"`. A pipeline
ending in another command, `;`, `||` and a command quoted for another shell (`bash -c "..."`) are not
warned. `verify-run.js run` refuses a step that is a dry run (by its flags, or declared with `refine --dry-run`): nothing is run, no pass and no fail is recorded, and the story bead gets one note that the criterion needs a real run; a criterion that is itself about a dry run is not refused. Where the dry run is itself the check (a syntax check such as `bash -n x.sh`), the Delivery Manager says so with the reason: `refine --no-dry-run '<why>'` (`"dry_run": false` and `"dry_run_why"` in a `--from` file; refused without a reason). The flag it overrides, the reason, who declared it and when are written into the capture and the evidence row (`dry_run_overrides`), and `evidence.js check` and `list` and the products view show them. Such a row counts only while the step and that reason stay as they were; a new command for the step is looked at afresh. It checks the same paths before it runs the step, and after it, a
run of the sealed runner or of `node --test` that reports no test (`# tests 0`, or no test file found):
either way the command checks nothing, so nothing is recorded and no andon is raised, and the Reality
Checker is told to have the Delivery Manager refine it. Plan writes steps with actions only, so on a command-line surface a story is neither ready
(`ready.js` blocks with `reality-check-command`, R-33) nor deployed (`evidence.js state <bead> deployed`
refuses) while a planned step group has no step carrying a command; both name the criteria still
without one. A bead with no script yet (one that states its own criteria) is refused deployed on a
command line too: plan it and refine its commands first, so no check bead is dispatched with nothing
to run. The runner
checks out the bead's deployed sha (the full sha) in `verify/<bead>-<sha12>` of the role directory,
runs the command there with the role's variables cleared and `DELIVERY_ROLE_DROPPED=1` set, so the
Reality Checker's session above the step lends it no role (a convenience, not a protection: a step that
unsets the variable is the Reality Checker's command again; a step refined with `--as-role` keeps the
Reality Checker's own role variables instead, and only for the one command that needs them,
`[cd <role directory> &&] node <path>/operator.js sync [--format-check] [--all] [--json]`: refine and the
runner refuse the mark on any other command, so no row, review or bead is written in the checker's name
by another command. The program is exactly `node`, the script path is absolute and resolves to this
plugin's own `operator.js` (compared by real path, not by name), the `cd` target is the Reality Checker's
own role directory (checked by the runner, which knows it), and the command holds no newline or other
control character; `--no-as-role` takes it back), saves the command, sha, stdout, stderr and
exit code as the capture, decides the result itself (exit 0, and the match found in stdout when the step
has one), and records the row through `run-record`, so the run cap, the capture rules and the andon on
a fail all apply. The agent types no result, and the scripts refuse a builder's row.
The run cap is checked before the checkout, so an over-cap run executes nothing and writes no capture;
a criterion with more than one step carrying a command is refused, never partly run. The runner runs
the source clone at the deployed sha, not the installed artifact, so the version it observes is the
clone's sha. A capture over 256 KiB per stream keeps the first 64 KiB and the last 192 KiB, with a line
between them that says how much is missing. It is not redacted: a command that prints a secret writes it
into the capture.
A spike about an external host has no story, script or deploy, so the Reality Checker runs its probe with
`verify-run.js probe <spike> --step <file> [--minutes <n>]` (default 15): the step file must be committed
in the project repository and unchanged, its text at HEAD runs with `/bin/sh` on the host in a fresh
temporary directory (nothing is checked out), and the capture keeps the project commit, the step's blob
sha, stdout, stderr, the exit code and the time. Any exit is a saved capture; when the step's comments
say what a code means (`2 = not signed in (owner step)`) the output repeats it. It prints the
`assumptions.js probe ... --artifact <capture>` command that records the row. Only the Reality Checker
runs it, and only on a spike whose assumption is `external-host`.
`start.js` adds the Reality Checker to a new team whose surfaces include a command-line one, and
`/delivery:team` warns when a declared surface only the Reality Checker can verify has no Reality
Checker on the team.

**Migration and cut stories.** The role gate asks a story for its evidence whether or not the Delivery
Manager made it ready: one never made ready (from before 0.22, or on the old checkbox template) is refused
the same way when a criterion has no counting row, or when it has no criteria. A story whose file cannot
be found on this host is let through. No warning is recorded on a close. A story that is cut or replaced closes on the owner's record:
`evidence.js cut <bead> --record <dec-...> --reason '...'` sets `state-cut`, then `bd close` or
`bd supersede`.

**What is cooperative trust.** The gates are discipline aids for cooperative agents, not a security
boundary. The role gate reads a close or a `state-verified` label through the common wrappers and refuses one whose
bead ids are not written out; the forms it does not see are listed under "The role gate". Claims are read the same way. Every other `bd` write is
open to every role, by any spelling. So a session can write any label or field, and rewrite
`evidence_head` to match a forged row. The durable control is not the label: a tier-1 fix and a
verified story also need the evidence and owner-record checks, and the done gate re-verifies a close
from the evidence chain against its recorded head and from the owner's records, so a state label alone
never closes a story. Beyond that, a builder could also edit a story file (which a ready hash then refuses as D1);
starting a script from another role's directory with that role's `DELIVERY_ROLE` set no longer gives that role
(since 0.65.24 the scripts read the session above the command, for a command that stays under its session), but `BEADS_ACTOR` given to bd directly is self-declared. What the gates do is make the
honest path the easy one, refuse the plain shortcuts the Vault took, and leave a record that an
independent review can check.

**The judge at the gates.** Advisory only. `shippable_unit` warns at the ready gate (`ready.js`). No session asks
`divergence`: the check that did ran in a hook that is gone. No new catalogue question was added: a criterion-kind question needs labelled cases first,
so mechanism wording is a word rule. The deployed sha is the one recorded with `evidence.js state`;
checking it against a health URL is not done yet.

### Waves, budget and selection

Owner rulings: never start what cannot be completed within the budget; half-built products are the
worst outcome; build in compounding waves, each shipped and verified before the next builds on it;
prefer work that builds on what is already verified; fixes and security first when the budget is
tight; block only on serious divergence, otherwise warn (R-34, R-36, R-41, R-23, R-31).

- **Waves.** A wave is a set of stories in one product area that together deliver a verified
  increment. Each story names `area:` and `wave:` in its frontmatter (the roadmap's Waves table) and
  materialise stamps a protected `wave-<n>` label and `metadata.wave`. A label, not a wave epic: a
  story's one parent is its phase epic, which carries the phase-review chain. The current wave of an
  area is its lowest wave with a story neither verified nor cut (a cut is the owner's, through
  `evidence.js cut`). `node ${CLAUDE_PLUGIN_ROOT}/scripts/wave.js show [<area>]` says it in plain
  words ("wave 2 of import: 3 of 5 stories checked on the customer's app"); `wave.js plan` lists each
  area's waves with what they still need and file overlaps inside a wave, and `wave.js close <area>
  <n>` records a finished wave; both append to `.delivery/waves.ndjson` and are the Delivery
  Manager's.
- **The budget.** Only the owner's figures, set through the question box (`budget.weekly_units`,
  `budget.usage_envelope`, `budget.lean_at`, and overrides of the estimate table). With none set,
  every budget check only warns. Estimates come from the size label and the model the builder
  dispatches (size-L on its large model, opus by default, so a large story costs about twice as much,
  which the owner weighs when setting the weekly figure): S 1, M 3, L 8 units
  on sonnet, opus 2x, haiku 0.05x, fable 4x, plus a 30% reserve for review, reality check and merge (owner
  overrides: `budget.estimate_s|m|l`, `budget.reserve`, `budget.unit_tokens`). Spend is what a script
  can read: cost-weighted tokens from every role transcript since the period start (one unit is 5M
  weighted tokens until a realign recalibrates it; a streamed reply at its largest reading; files read
  in chunks from where the last scan stopped, within the caller's deadline, the figure marked partial
  when it ran out), counted from the status line's weekly reset, else from the owner's week start
  (`budget.period_start`), else over the last 7 days, and capped by the status line's weekly reading when
  `usage.js statusline` is wired as a role session's statusLine command (subscribers only). The CLI
  has no usage command. Each reply is counted once across the transcripts, each kind of token it
  records at its model's published price relative to Sonnet 5.6 input (cache reads and the two kinds
  of cache write apart, fast mode and US-only inference included; the tables, their source and the
  date read are in `scripts/lib/usage.js`). A model, speed, service tier, place or kind of cache write
  the tables do not know is counted at the nearest known price, and `usage.js show` names it and says
  it is assumed. Web searches are not in the total; `show` says how many there were. A compaction's
  own cost is counted only where the transcript records it as a part of a reply. In-flight work, stories and fix beads alike,
  keeps its estimate plus reserve (only the reserve once merged). `lean_at` is a share of the weekly
  allowance. Only the plugin's reader writes `.delivery/usage/`; no role writes it (a rule; nothing checks it). `node ${CLAUDE_PLUGIN_ROOT}/scripts/plan.js budget` shows remaining
  against what each current wave still needs; `usage.js show` the raw readings.
- **The spending report.** `usage.js show` gives the period's work on two lines and their sum, each in weighted
  tokens and in US dollars at the published prices (not a bill): the team's roles, and other sessions on the
  project. A session is on the project when it started in the project folder or below it, or in a worktree `git
  worktree list` shows for the project today; all its replies count, with its subagents', wherever it went later.
  A session started in or below a role folder, also of a role no longer on the team, is on the roles line. The
  folder is the one the transcript records (on the first line that has it as a field of its own, however long
  the lines before it; a transcript recording none is not counted and `show` says how many). Another project is
  recognised by its own `.delivery/team/team.json`, or by a role folder's `.delivery-role.json` naming another
  project root; the nearest one wins. A project inside this one is not counted, and neither are a removed
  worktree outside the project folder, a product checkout elsewhere or a removed transcript. Of a session that
  is not the project's, only the lines up to that one are read, and nothing is kept or shown. A model named as a
  regional cloud name (Bedrock, Vertex) is counted at the global price and named as assumed, without account
  numbers. The budget and what is left still count only the transcripts of the roles the roster names.
- **What the plan holds.** The role gate refuses no claim for the rules here: whoever types `bd update --claim` has the bead. They are
  read by `plan.js select`, `plan.js today` and the Delivery Manager's `watchdog.js pass` (`lib/daily-plan.js`
  `claimAdmission`), which do not offer what they hold; "held" below means that and no more. A story outside its area's
  current wave (D5), a file overlap with a story in progress, a new area (nothing built there while other areas hold
  work) with no recorded reason (R-41) and a story that does not fit inside a wave under way are only noted. Held
  whatever the budget is a story that needs a reality check in an area where none has passed end to end yet,
  while another story built there needs one too (R-33). The rest that is held is
  half-built risk, and only under an owner-set budget: a story that would start
  its wave when the whole wave's estimate plus reserve exceeds what is free after in-flight work (D5); a later-wave
  story when what is left cannot finish the current wave as well (D5); a new area near the limit (D5);
  a new area with no recorded reason at half the budget or less (D1). A recorded reason is the owner's
  Yes to `goal.js ask area_add <area>`, or a row of a roadmap's `## Areas` table citing an owner record
  that verifies. Near the limit means that once in-flight work is paid for not even a size-S story
  fits.
- **Fixes and security fixes.** A `bug` bead counts as a fix only with `fixes:` in its bead metadata
  (a story file's line is a note and never counts) naming a merged, deployed or verified story, a counting failed check row (the Delivery
  Manager's or a Reality Checker's), or the owner's own report of the defect (a record resting only on
  the owner's words, not a goal decision, scoped to the bead or naming it); a `security` bead with
  `finding:` naming a review finding by id (`.delivery/reviews/<file>#<id>`) or a finding bead
  (labelled `security` and `finding`); review files are the Delivery Manager's, Product
  Manager's and Reality Checker's to write (a rule). Never the bead itself. The owner's report must name the defect in the
  owner's own words, not in the recording agent's statement. The labels and links are the Delivery
  Manager's and Product Manager's to set. Linked fixes skip the wave, lean and new-area rules and must
  fit what is left with their reserve; a label alone is ordinary work with a `fix-unlinked` warning.
  A peer agent's message is captured as an input but is never the owner's record, for fixes, cuts,
  waivers or area reasons alike.
  A prompt that no one typed into the session is kept with source `tool`, never `human`: it is never
  pending and cannot be cited. That covers the prompt of a `claude -p` run (no origin stamp; a
  watchdog wake is dropped as before), the command-line prompt of a `claude --bg` session (its first
  prompt), and any prompt that opens with the relay marker. A session or tool writing a prompt for
  another role marks it with the relay marker: it opens with its sender and
  `(operator tooling, not the owner):`, for example
  `From the host session (operator tooling, not the owner): ...`. The owner can still quote the
  marker, since only an opening counts.
- **Selection.** `node ${CLAUDE_PLUGIN_ROOT}/scripts/plan.js select [--record]` ranks ready work, with a story or without: tier 1
  linked fixes, then what has the three answers below, compared in order, then what lacks them (a P0 that lacks them comes first: it waits for no question); between equals, the item's priority, tier 2 before tier 3 (new areas), then score (verified dependencies 3 each, an area or surface
  with verified work, the current wave and whether it is under way, existing files changed, `reuses:`
  entries), then size. Work of a later wave comes after the current one's. What may not start now is listed apart with its reason, and every other open item under the
  reason it is left out: shipped (a state on record, or a state label that is not a copy of its parent's), held by someone,
  another role's, open work under it, waiting for other work; deferred ones are counted, and those that have their answers named. What is not built yet is worth no more to draw on than
  nothing, and a deferred item is not work that will use a result. An area is one the item names
  itself: work whose only group is its parent is never a new area. Answers are asked for until five items have them, and always for P0. With the typed
  judge on, `builds_on_verified` and `is_fix` are asked as advisory input. `--record` writes tier,
  score and reasons on the chosen bead (`metadata.selection`) and the warnings in the ledger.
- **The three answers.** An item says what it draws on, what it leaves behind and how it reaches a customer, in its
  bead's `metadata.answers`, written by the Product Manager or the Delivery Manager: `ready.js <bead> --draws-on
  '<ids or features>' --leaves '<queued ids>' --reaches '<where its use will be seen, or ask whom>'`. A reference may
  carry plain words, `<id> (recipe scaling)`; `--name` gives a technical title a plain one, on a finished item too. There being none is an
  answer with its reason: `nothing: <why>`, `one-off: <what a customer gains>`, `nobody: <why not yet>`. A `bug` of size
  S (its label, else its story file) needs the first and the third, and ranks as a one-off for the second. Checked: an answer is not empty or a placeholder,
  and the items and features it names exist (features of `.delivery/feature-map.json`, which each merge writes, so a role without a product
  checkout can name them; what it lacks is looked for at the HEAD of the role's product checkout); not that it is true, wise or in plain words.
- **Where they are asked for.** `ready.js <bead> --record` refuses an item with no `ready_hash` that is not in progress
  or closed while an answer is missing, and prints one command for all that is missing; the same command with `--record`
  does both. Passed, it prints the line the owner reads. The role gate refuses the claim of a story with a story file
  that was never made ready and lacks an answer, and `plan.js select` lists it under Not now; a linked fix may start.
  An item made ready before goes on, and work in progress changes hands. `ready.js --sprint <bead or story file>...`
  prints, in a role session, the lines for the owner and every missing answer; when every item has its answers and none
  reaches a customer, it asks the owner. The Delivery Manager's run declares the sprint (below). Without a role session it reports the impact of story files
  only (`--project .` where there is no team). Names that read the same are numbered, `A technical change (1)`.
  Not refused: an item with no story file cannot be made ready, so it starts at once. Whoever claims one with no answers
  is told so in one line, with the command that supplies them; so is a child
  that only inherited its `story` label. Not told: a bug (urgent ones
  start at once on purpose), a linked fix, an epic, a decision, what is labelled merged, deployed or verified, and
  `spike`, `docs`, `phase-review`, `drift` and `reality-check` items. An item under way with no answers is shown to the owner as "no reason is recorded for this one".
  Whether an answer names a customer is a word rule. `nobody`, `none`, `not`, `never`, `internal` or `next` at its start,
  or words such as "only the team" and "customers will not see it", count as no customer. When the rule errs, it is meant
  to err towards asking the owner; an answer that says it in words it does not know is read as a place.
- **Looking back at a sprint.** `ready.js --sprint`, run by the Delivery Manager, writes one time on its items
  (`metadata.declared_at`): they are one sprint. A list that shares an item with the last sprint adds to it, and so does
  a list of urgent work while that sprint runs. But while four finished items wait, a list with more new items than
  unfinished ones it carries over from the running sprint is a new one, and is refused; so is any new item while four of them
  are from sprints before the running one. While four or more finished items of declared sprints (closed, cut, or
  set aside after they began) wait for a look back, two things are refused: a new list, and the first `ready.js --record`
  of an item that is in no declared sprint (there the items of a sprint that still runs do not count). Never refused: a claim
  (whoever claims such an item is told), and a bug, priority 0, a linked fix, an item with an `a3` or an
  item with no story file, alone or in a list of nothing else. With nothing declared nothing waits, so an upgrade holds nobody.
  `review.js look-back` prints a text for a new subagent. `look-back facts <items>` checks in this session's transcripts
  that a subagent was given exactly that text and began after the work ended, then prints what the owner wrote since the
  last look back (since a day before the first declaration, when there is none), the reviews, checks and warnings on
  record with their ids, and how to look. The owner's messages come from this machine's transcripts, of the role sessions and
  of plain sessions inside the project's folder, and, where another project's Chief of Staff serves this one, from what that
  project captured of the owner's messages to them, about whatever product. An answer to a question box is printed with its question.
  They are printed only: this plugin writes them to no project, tracker, record or log, but Claude Code's own transcript of
  whoever reads them holds them. One line says what was not read. `facts` and `record` are refused until the subagent has run each itself; after that the tool cannot
  tell the subagent from the session that started it. `look-back record <items> --findings <file or ->` writes one row to
  `.delivery/reviews/prs/look-back/` (`review.js show look-back`): the ids read, what the owner's messages teach and what
  became of it, and up to three lessons, each with evidence, cause, change, role, area, sign, state and the open item
  that carries the change. Refused: ids the facts did not print, an item not read, an empty field, a lesson of the owner's when no
  message of theirs was read, and their own words (six in a row, or a whole message of four or five). No lesson is a valid result.
  Each lesson is also written as a note on its item: the change, the sign, how many items it rests on, and that it is advice.
  When bd refuses the note, the record stands and the command that adds it is printed. Declared items that are still open are
  named with their state, and looked back at once they are finished. The next look back prints every lesson still open,
  oldest first, with its sign and its item's state, and `record` needs one answer to each: `kept` (it is settled) or
  `changed` (its change, its sign or the item that carries it), both with evidence; `dropped`, with why; `not made yet`,
  with why, only while its item is open; or `too early`, with what is missing and the items finished since the change shipped
  that could have shown the sign, until three are named. An item closed with no merge on record is shown as that, and counts
  from its closing; the lesson's own item and reality checks are no such items. The owner's sentence has at most 200 characters. An earlier row is never changed, no lesson is dropped by itself, and
  no work waits for a lesson. At the next sprint the lines for the owner say what was kept, changed or dropped since the
  last one was declared. Whether an item could have shown a sign is the reader's judgement, which the tool cannot check.
  With `--alone` a role runs both itself and the row says that it was not independent; the Product Manager, the Delivery
  Manager, Builders and Reality Checkers are refused. The owner skips a look back with a Yes to `goal.js ask look_back
  skip`, for what was declared until then. A Chief of Staff who serves this project from another adds `--project <root>` to
  either command, as the tool prints it. The tool cannot tell whether a lesson is wise, nor whether it weakens a check.

### Assumptions and spikes

Owner rulings: build on evidence, not on a reading of the documentation; block only on serious
divergence, otherwise warn (R-14, R-15, R-16, R-18; D4).

- **The register.** `.delivery/initiatives/<initiative>/assumptions.md` (template
  `templates/assumptions.md`), one table row per assumption: `Id` (A-n), `Statement`, `Kind`
  (`external-host`, `platform`, `data`, `customer`, `internal`), `Criteria` (`<story>#<n>`, space
  separated; a bare story id is every criterion), `Status` (`assumed`, `observed`, `refuted`),
  `Evidence` (an `ev-` row) and `Decision owner` (`DM`, `PM`, or `owner` when the answer decides
  scope). The Criteria column is the only link between a story and its assumptions. Only `assumptions.js`
  writes the file (a rule: nothing refuses a hand edit, and the gates re-verify every status, below).
  Every write takes a lock on the register for its read, check, id allocation and write, so
  two sessions never lose each other's rows; a held lock refuses and asks for a retry. `node ${CLAUDE_PLUGIN_ROOT}/scripts/assumptions.js list [--plain] [--json]` reads it;
  `--plain` covers every initiative and is the Chief of Staff's wording ("blocked until we check
  whether ...", "waiting for your decision: ..."), and says "No assumptions recorded." when there is
  no register. `add` is the Product or Delivery Manager's and starts a row `assumed`.
- **The gates re-verify every status.** At ready and in the plan an `observed` or `refuted` row counts only
  when its evidence row exists on an intact chain, on a bead of the same initiative, is an observation
  of that assumption (below), and no reopen of the assumption came after it. Otherwise it is treated as
  assumed, with an `assumption-unverified` warning, so a hand edit of the register gains nothing.
- **Spike beads.** Materialise makes one spike bead per `external-host` assumption, whatever its status,
  `<prefix>-<initiative>-spike-a-<n>`, blocking the stories its criteria sit on: the evidence and the
  acknowledgement live on that spike's chain. A Spikes table row naming the assumption in its
  `Assumption` column gives it its question, decision, decision rule, decision owner and time box (the
  table is read by header; an older four-column table still parses). A spike with no decision rule is a
  materialise warning.
  Rules the roles keep, which nothing refuses: only the Delivery Manager removes the `spike` label, and no one, the
  Delivery Manager included, deletes a spike while an open story rests on its assumption.
- **What observes an assumption.** `assumptions.js probe <spike> --host <where> --observed '<what was
  seen>' --artifact <capture>` appends a probe row to the spike's evidence chain. A probe row is typed by hand, so it also names the
  machine it was recorded on (the host `team.json` gives that role), or why none is named; `probe`, `observe`,
  `refute` and `list` say it. An `external-host`
  assumption is observed only by the Reality Checker's probe in the real host (the script refuses another role), never
  through a twin. Other kinds may also be probed locally by a builder holding the spike or the Spike
  Researcher. `assumptions.js observe|refute <A-n> --evidence <ev-id>` (Product or Delivery Manager,
  Spike Researcher, or the builder holding the spike) refuses any other row, and a refused settle is a
  warning. A refuted assumption is not observed again by a later probe: it returns through a new design
  or the Product Manager's `assumptions.js reopen <A-n>`, which writes a reopen row on the spike's
  chain; only a Reality Checker probe in the real host, newer than that, observes it, whatever its kind
  (refuting it again is not restricted).
- **The design change, by command.** The Product Manager adds the new design's assumption (`add`), or
  moves an existing one with `assumptions.js relink <A-n> --criteria '<story>#<n> ...'` (not on a
  refuted row; recorded as an `assumption-relinked` warning), and retires the refuted row with
  `assumptions.js retire <A-n> --reason '<the design change>'`: its Criteria cell becomes `retired:
  <links>`, kept as history, and a retire row goes on the spike's chain. The gates honour retired links
  only on a refuted row with that retire row after the refutation; anywhere else they stay live. A
  retired row is not reopened. Then the Delivery Manager re-records ready and the story and its area
  start again. `reopen`, `retire` and `relink` are the Product Manager's (the script
  checks the role).
- **Twins (R-18).** A test double or twin counts as a probe only for an `internal` or `platform`
  assumption, with `--twin <recording>`: a JSON object with `source`, `recorded_at`, `recorded_by` and
  `exchanges` (non-empty request and response pairs), or a HAR file. The probe row keeps the recording's
  sha256, recorder and capture time. Who made the recording is what the file says: this rests on
  cooperative trust, like the rest of the record. Any other twin row (no recording, an incomplete one,
  or a `data` or `customer` kind) is kept with `counts: false`, recorded as a `twin-unrecorded`
  warning, and is never a result.
- **D4 at ready and in the plan.** A story whose criteria sit on an `external-host` assumption that is
  (effectively) `assumed` is not ready (`ready.js`, by bead or with `--story <file> --initiative
  <slug>`, reports a block and `--record` stamps nothing) and the plan does not offer it. A child bead of that story is held too, for its `criterion`, or for all of them
  when it names none, and by its story's area pause unless the child or the story is a fix. Once observed, the story waits for the decision owner's acknowledgement of that
  result. Every other kind, assumed, refuted or with an unacknowledged spike, is a warning.
- **Build now, release after the check.** The owner may let an item start while an assumption it rests on
  has not answered. `ready.js <item> --record --before-check <dec-...> --waits-for <A-n,...> --check-on
  '<where the check runs before the release>'` records it on the item (`before_check`). The record must
  verify, name the item and carry the label `before-check`; no other yes counts. While it stands, the
  refusals for the assumptions it names are warnings, and any other open one blocks as before.
  `--check-on` is required: when the check can only run on a released build, split the item or ask the
  owner. The hold is on the merge, since a merge can reach the customer by itself: the merge gate
  refuses a pull request while an assumption that a bead of it, or one above it, waits for, or an
  external-host one linked to it, is not observed with its answer accepted, whether the item was made
  ready or not, and also when the register cannot be read. Withdrawing the record or moving a link does
  not lift it. An accepted answer does, or another record of the owner for that item: what an item waits
  for is changed only with a record it has not used before. A refuted answer stops the item until the
  Product Manager retires the assumption and ready is recorded again on the changed design. A register
  with a damaged row refuses as one that cannot be read. Not held: the exact revert of one recorded merged
  pull request (its message says "This reverts commit <sha>"; taking back a revert, or a merged change that
  removed all of an earlier one, is not one; a removal that also edited a line beside those, or wrote a new
  version number over the earlier one, is not recognised), and, for what is
  above it, a bug linked to a shipped story or a failed check on one. The day's plan, the
  Delivery Manager's pass and the automatic job name the check a held pull request waits for, and never
  ask for its merge.
- **The acknowledgement.** `assumptions.js ack <spike> --result <ev-id> --decision '<the decision taken>'
  [--record dec-...]` names the counting result it approves and is newer than it; it counts only for
  that result, so a newer result needs a new one. Only the declared decision owner acknowledges: the
  Delivery Manager for `DM`, the Product Manager for `PM`; for `owner`, either of them citing the
  owner's record scoped to that spike or assumption (its scope names the spike bead, or carries the
  label `assumption:<A-n>` or `spike:<id>`), re-verified each time the plan reads it. A spike that answers an
  external-host assumption is closed only with a result and that acknowledgement (D4), a rule: the role gate judges
  stories, not spikes. A story resting on it stays held either way.
- **Refutation and the andon.** A refuted `external-host` assumption stops every story resting on it
  (D4) and pauses their area: other non-fix stories there are held while a story rests on it, each
  story read against its own initiative's register, and `bug` and `security` work goes on. `ready.js
  --record` stamps the assumptions it was recorded on (`ready_assumptions`, protected), so a story made
  ready on one that is later refuted is held until the design changes and ready is re-recorded, which
  also resolves the `assumption-refuted` warnings `refute` wrote for the Delivery Manager. A refuted
  assumption of another kind is a warning, with no area pause.
- **Not yet.** Probe size and blind-retry warnings (R-17), the `assumption_source` judge question
  (it needs labelled cases first), and the R-01 goal sheet's blocking unknowns. A program that writes
  the register or the evidence files another way is not seen (cooperative trust); the gates' re-verification is what still holds then.

### The plan stays true to what shipped

Owner ruling (2026-10-31): a planning repository and feature map that drift from the product defeat the
product, so keeping them current is enforced, not remembered.

- **What "up to date" means** (`node scripts/plan-sync.js check`, read only):
  - every story file's `status` matches its bead: a closed bead means `done`; a claimed, merged or deployed
    one means `in-progress`;
  - the feature map (`.delivery/feature-map.json`, and `.delivery/feature-map.md`, titled Code map, to read) is newer than
    the last merge in the review records;
  - no plan document in the project root (`.delivery/initiatives`, `stories`, `sprints`, `decisions`,
    `personas`, `reviews` and the map) is uncommitted or unpushed.
- **Who keeps it so.** `merge-gate.js merged <pr>` runs `plan-sync.js apply` itself after recording the
  merge: it advances story statuses, rebuilds the feature map from the product's default branch, and
  commits and pushes the plan. `merge-gate.js check`, and the role gate before the Delivery Manager's
  `gh pr merge`, refuse while `check` reports anything, naming `plan-sync.js apply` as the way out.
  Nothing tells a session at its start that the plan is behind.
- **The feature map** lists what ships (the derived and declared features of `lib/features.js`), what each
  open story reaches through its Files and modules table, and a log of what each merge added and removed.
  It is generated: edit the plan, never the map.
- **The product copy.** The map reads the role's product worktree, else `product_url` when it is a local
  path, else a bare copy in `.delivery/cache/product.git` (git-ignored) cloned from `product_url` or
  `https://github.com/<product_github>.git`. The sync that runs after a merge never makes that first
  clone, so a merge never waits on a download; the explicit `plan-sync.js apply` does.
- **Only forward.** Statuses only advance. A story marked done whose bead was reopened is reported, never
  rewritten: reopening is a decision someone looks at.

### The map by capability

`map.js features` and `impact` count a file as a feature and follow every tie any number of steps. Where a product's code
is one knot, every change then reaches the same features. The map by capability answers from a list the team declares.
**It is information: no gate, review or story check reads it, and the `features` key drives them as before.**

- **The list** stands in the product's `.delivery/features.json`, beside `features`, and changes with the code, in a
  reviewed pull request, or beside the page in the project repository (next item). Every pattern is a path from the repository's root, `*` within a folder and `**` across folders.

  | Key | What it holds |
  | :-- | :-- |
  | `capabilities` | one entry for each thing the owner can do or rely on: `id`, `area`, `name` (their words), `anchors` (its own files), `tests` |
  | `shared` | `anchors` and `tests` of ground that no single capability owns |
  | `unowned` | the code no capability names yet (`file.js#fn, other`, or a file): a list that only shrinks |
  | `runs_nowhere` | code of that kind that nothing in the product runs (a test may): neither claimed nor lost. Kept by hand: the check does not test that a name on it is really dead |
  | `proving` | `anchors` and `tests` of how the product itself is tested |
  | `none` | documents and version files: they change no capability |
  | `draft` | why the list is not confirmed; every answer repeats it |
  | `root` | the folder the list accounts for; without it, the folder that holds `.delivery/` |

  A file two capabilities claim names both. In a file that carries several, a claim may name functions: `src/shop.js#offer,
  main:refund`. The name is a top-level function or variable, `Class.method`, a tool by the name it is registered with, or
  `function:part` for a command, a named helper of a long function or a function in a table of them; `*` stands for any
  part. A function somebody names belongs to those who name it, the rest of the file to who claims the whole file, or to
  the shared ground. JavaScript and TypeScript only. A test file inside a capability's own folder counts as its test. State and
  proof are not kept here: they are read from the records.
- **Code no entry names.** A list with the key `unowned` is held to it: `capabilities --check` fails on a top-level
  function or class of shared ground, or a skill, role, agent or hook file, that no capability claims and neither
  `unowned` nor `runs_nowhere` lists, and on an entry of them that is claimed or gone by now. With `--since <commit>` it
  also fails when the list grew since that commit (a function moved to another file keeps its place) or was taken out;
  where the commit is not there, as in a shallow copy, that is said and not held. Values, imports and statements are not
  listed. A list without the key is not asked. With the check of such a list it also prints, and fails nothing on, each
  file one capability claims whole whose code another capability's code calls.
- **Role, skill, agent and hook files** call nothing, so they are tied by what they name. Asked about one (`roles/*.md`,
  `agents/*.md`, `SKILL.md`, `hooks/*.json`, `.claude/settings.json`), `impact --by-capability` says which capability owns
  the file, or that none does, and for each script or `/plugin:skill` its text names, the capabilities that own it, with
  the line and the text there. A capability that owns only some functions of a named script is marked so. A name that fits
  several files ties nobody and is listed; a named script nobody owns is listed. The part is in no count and picks no
  test: a name is no proof that the file runs what it names.
- **The list beside the page**, for a product whose repository may not carry the plan's words: the project repository's
  `.delivery/capabilities.json`, next to `.delivery/product-map.md`. It holds no name. An entry has an `id`, `anchors`,
  `tests` and, to tie it to the page, `items`; the other keys are those of the table, and paths are from the product
  repository's root. A row is an entry's where the row's comment says `cap=<id>`
  (`<!-- items: a, b; cap=checkout -->`, two capabilities as `cap=checkout+refund`) or names one of the entry's `items`.
  A row with no item (`before the team`) is tied by `cap` alone: `<!-- items: ; cap=checkout -->`, which
  `product-map.js` leaves as written. What the capability is called is the Feature cell of its rows, in page order, joined
  with `; `, and its area that of the first; both are read at each run. A row under
  "You asked, not working yet" counts too, named by what was asked with "(asked for, not working yet)"; one whose row says "left out by you" counts as cut; a `dropped=` or `cut=` that does not hold leaves it asked for.
  The Product Manager writes the file.
  - **Which list is read**, first that applies: `--register <file>`; the product's own `capabilities` in
    `.delivery/features.json` (at the head or, for a diff, at the base); the project's `.delivery/capabilities.json`.
    A product with its own list is answered as before, and where the project has a file too the answer says that it is
    not read.
  - **Which project folder**: `--project <root>`; else, for the role that writes the list (the one whose brief's
    `lane_writes` covers it: the Product Manager), its own `project/` clone where it holds the file, and where it does
    not, the project's copy, which the answer says; else, and for every other role, whose clones nobody brings up to date
    for this, as `product-map.js` and `trace.js` find it, the role session's project, or the
    one the folder is in. The product is `--repo`, else the folder: run from a role folder with `--repo product`, or name
    both. Where `team.json`'s `product_github` and the repository's own `origin` name two GitHub repositories, the
    project's list is not read, and the answer says why. Where either names none, or there is no `team.json`, the list is
    read and the answer says "not checked against this repository". The answer says which folder it was, with the project's name and
    product where known; the path, from the home folder where it can be, only where neither is.
  - The project folder is read as it stands, with nothing fetched. The answer names the project's commit, and says when
    the list or the page is not in the project's commits, has changes not committed, or when it could not tell. The same
    commits give the same answer only where it says none of these. A diff reads the one list for both of its sides.
  - **What is reported.** An entry whose row is not on the page, an item of an entry that no row names, a `cap=` on the
    page that no entry has, and a `name` or `area` written in the file are wrong in the list: `capabilities` names them
    and `--check` exits 1, as for a pattern that matches nothing. A row whose state is `cut` names nothing: an entry tied
    only to such rows is reported as one with no row. A row of the page with no entry is listed by `capabilities`, also
    under `--check`, and does not fail it: a row may be planned, or its code may be in another repository. A `cut` row is
    not listed. A page that is missing or damaged, or a list that cannot be read, refuses the command.
- **`map.js capabilities`** lists them with their files and tests, then the files nobody claims, the patterns that match
  nothing, the listed tests that use none of their capability's files, the files of several capabilities, and,
  for information, code files where nothing we can read names the file or its folder, and exported functions that nothing
  we can read uses or names, by the search described below, with its limits printed beside them. A file on
  that list may still be loaded in ways the tool cannot read: it is no advice to delete. `--check`
  exits 1 on a file or a rest of a file nobody claims, a file or function pattern that matches nothing, or a mistake in
  the list; never on a file or function that nothing names.
- **`map.js impact --by-capability`** takes paths, `--story <file>` or `--diff <base> [<head>]` and answers in this order,
  each with its files:
  - **Certain**, the change edits it:
    1. **Changed**: a file or a function the capability owns, with the functions named. It says that the capability's own
       code was edited, whether that was meant for it or not, and not that it behaves differently. A helper edited inside a
       long function also changes whoever holds a part of that same function that calls it; between functions or files that
       is a use, under 6. The helper is matched by its name, so a part that only has a parameter, a local value, a
       property key or an inner function of that name is named too; a value worked out with an arrow
       (`const sum = x.map((a) => a + 1)`) counts as a helper. An edit that only adds a
       name to what a file gives out (`module.exports = {…}`, `exports.x = x`, `export { x }`), for something that stood in
       the file before, or puts plain names in another order, changes no capability: the file is listed under 10. Not so
       where somebody goes through all it gives out (`Object.values(x)`, `{ ...x }`, `for (const k in x)`). Any other
       edit of the exports counts as one of the file: a name taken off, one that stands for something else, another source. Where the function behind the name is new or edited, that counts. "A file of several, not told whose
       part" is said where the function cannot be told. A change of comments or layout alone changes nothing, and is
       listed. Where git shows no line of a change, the file's mode or its first line (`#!`) changed, the whole file
       counts. The answer is read from the two commits: no attribute of the working tree and no git setting alters it.
       A change of `hooks/lane-groups.json` is a change of the lane rule, so its owner is here, with each change in words:
       "what a role may run changed: `<group>`: `<script>` `<subcommands>` added", "removed" or "moved here from" another
       group. New leave is the one exception.
    - **What a role may run**, only where there is new leave: a command, the groups that may now run it and the
      capability whose command it is (`mayRun` in `--json`). It is new leave only when something is only added, the command
      or subcommand did not exist before the change, and its program is among the files the change edits. It then puts the
      lane rule under 1 only if something else of the rule changed, and names nothing that rests on the list. Where nothing
      else of the rule changed, the changed tests of the rule stand here and not under 2. Leave taken away or moved, a
      condition changed, every subcommand allowed, or leave for a command that already existed is a change of the rule,
      and so is any doubt: a program that held the word before, one that does not hold it now, a new program that is an old
      one renamed, or a word that stands in the program beside a command it had (`case 'record': case 'rec':`), as it may be
      another name for that command.
    2. **Only its tests changed.**
    3. **Named by a brief, or by a row of what a role may run**: the changed words of a shared document name its script
       or skill. A long line names only what changed in it. The capability whose script a changed row of
       `hooks/lane-groups.json` names is named here, as its wiring changed.
    4. **Shared ground changed.**
    5. **The proving tools changed**: the whole suite is asked.
  - **Possible**, it was not edited but uses what was, so it may behave differently; each has the file, the line and the
    function to read:
    6. **Uses it, one step**: in another file or in the same one. A changed private function counts as a change of the
       functions of its file that call it. In any language but JavaScript and TypeScript, and where the function cannot be
       told, the whole file counts. A changed compose file names what runs in each service, and a script that starts
       services what runs in those. Where only settings of a compose file changed (`environment`), it names the code of that
       one service that reads them by name, also through one record of settings (`{ vatRate: env.TILL_VAT }`), and who uses
       that code, one step. Beside them it names what runs in the service, unless the service's own program file is seen to read
       that setting itself: a library, a file loaded by a name made at run time or the command may take it too. In any doubt it
       names only what runs in the service, as for any other line: a setting that no code
       names or that the runtime reads by itself (`TZ`), settings read by a name made at run time, handed on whole or left to
       another program. A compose file whose blocks stand for each other (`extends`, `&x`, `*x`, `x-`, `env_file`) is not read by setting at all. Changed code that runs when its file is loaded reaches every file that is seen to
       load it: a statement outside any function, a function that such a statement calls or hands over, and one that
       is called, or handed over, where a variable at the top is given the result of a call (`const x = make()`), not
       where that call stands inside an object or an array. That is one call away and no further: what such a function
       calls in turn is not followed. `X.y = f` and `X.on(…, f)` at the top of a file count as X using f. Not seen: that an
       exported object or array is filled by a changed function, and that an event passed by a name in a string reaches
       who listens for it. A page, a prompt or a data file reaches the code that opens it by a path that says which. An index file of the same capability that only passes a function on is looked through.
       A method called on an object is told by its name, and by its class only where the function that calls it makes the object
       itself (`const store = new DayStore();`) or takes it as a parameter with its class (`store: DayStore`), or calls it on `this.store` where its class
       declares that property with a class (`readonly #store: DayStore`) and sets it to nothing else. A declared class tells it only
       where the changed class lacks one of its methods and no class extends or implements another there. A value passed or set through a cast or `any` is taken at the declared class. Anywhere else, as a property with no type, a loop or an arrow function's own name, every class with a method of that name counts.
       A caller that names the subcommand it runs (`till.main(['state', id, 'paid'])`) is not named for an edit that only another
       subcommand runs. This is read where the program compares its first words with `===` and returns, and nothing writes to the
       words before; wherever the call, the words or the branch cannot be told, the caller is named.
    7. **Uses it through shared ground**: a shared function uses what changed, and the capability uses that function. Not
       followed further.
    8. **Shares data with it**, with no call between them: a changed function writes what a function of the capability
       reads, told by the name both hold, with file and line on each side. The names are tables and series of a query, the
       `kind` or `type` of a record, fields written with an underscore, data files, and folders under a dot folder. A
       field and a kind count where their own line changed; `+=`, `||=`, `++` and the like write a field as `=` does,
       and taking one out of a record (`const { sent_at: at } = row`) reads it. A function that writes anything writes each file and
       folder it names, unless the path is seen to go only to calls of Node's `fs` that read it, straight, by `path.join` or in a constant. For a
       statement outside any function, only the file, folder or table it writes counts, where one of its own lines changed. A name that more than eight capabilities hold, or half of all,
       ties nobody: it is told apart, as widely shared data (below). JavaScript and TypeScript only.
  - **No answer**, and in no count of the first line:
    9. **In the same file, no tie found**: not changed itself, and nothing says that it is affected (`sameFile` in `--json`;
       its tests are still among the tests named). What a changed `main` or dispatcher runs, what a
       program it starts by a path holds, the tools that share a server's changed part, and what `main` runs after the
       changed function. On 20 merges read by hand, 13 of the 14 given were not affected.
  - **Widely shared data**, which is no tie: no capability is counted or listed for it. First the names that the change
    writes, a line each with how many capabilities use it (`widelyShared` in `--json`). Then one closing line for the
    other names that the changed capabilities use, of which no write was found in what changed (`widelyUsed`): a write
    under a name built at run time is not seen, so this does not say that the change only reads them. `--all` lists both
    groups, each name with its capabilities. A list that grows can push a name over the limit; it then stands here
    where ties stood.
  - 10. **Not seen**, always: files nobody claims (the count above is then "at least"), briefs that name no command, files
    whose functions cannot be told, services whose program cannot be read, data too many capabilities name, who names a
    changed file or may load it and is no tie above (an import by an alias or by the name of the package it stands in, a page's
    script, a word, its folder), "not told whether it uses it", with file and line, and once for the answer who may load
    a changed file by a path made at run time, files too large to read by function
    (more than 3,000 parts), mistakes in the list, and what is never read: programs started by a string, what a changed prompt makes an agent do, and data under a name made at run
    time. The answer also says that it does not find a tie through data or settings that no code names, nor one through
    a file that is loaded while none of the edited functions is used.

    Four more cases that it does not find, so look for them by hand:
    - A command that has a second name, where the names stand on several lines (`record: save,` and below it
      `rec: save,`): the second name is not seen to be the same command, so a new one can be told as a new command.
    - A record put together by a helper that only returns it, and kept by somebody else: the helper is not seen to write
      its fields.
    - A value that changed while the line that writes it did not (`const hash = …` changed, `rec.ready_hash = hash` as
      before): the field is not told as written.
    - A write made by a helper in another file: when only the helper changed, or only the value handed to it, the write
      may not be told.

    Three things that it does not tell apart, so a capability it names under **possible** may well not be affected:
    - An edit that leaves the behaviour as it was: a function written in another way counts as changed.
    - A shared object: where one object (a `store`) is handed on to many, whoever is handed it counts for all it can do, not
      only for the methods they call.
    - The fields of a result: where a function returns one more field, or one of them differently, each caller counts,
      also one that never reads that field.

  **A story or a list of files names files, not lines**, so nothing in the answer is certain, and it says so: each
  capability with a part in one of the files is listed as "may be changed", and who uses any part of them as "at most",
  counted by whole files. Those the story names itself come first: by an id in a line `capabilities: a, b` at its head or
  as `cap=<id>`, or by a function of theirs in the row of the file (not where the row says that it stays or is only used).
  A path written `scripts/x.js#fn, other` counts only those functions, and who uses them. Beside a `--diff`, what the diff
  edits stays certain. How often such an answer is right was not measured.

  A proving tool that the product also loads, starts or names at run time names those users under 6 or 7, besides asking for
  the whole suite. A tool that stands in for a command (a test's own `claude`) is named by whoever runs that command too.

  **How far to trust it.** Two readings by hand, each of twenty merges, ten of this plugin and ten of another product, by a
  reader who did not build it: first without the tool's answer, then judging what only one of the two named. The first was of
  an earlier version, the second of this one. The plugin's figures were read with its capability list as it stood before
  0.65.127; the list has since given some capabilities a smaller part of the ready command, which moves a few names between
  "Changed" and "Uses it, one step" and adds some to the second.

  | "Changed", both products | First reading | Second reading |
  | :-- | :-- | :-- |
  | Changed on purpose, named | 68 of 68 | 64 of 64 |
  | Names only edited, with no difference in what they do | 33 of 103 | 16 of 80 |
  | Names not changed | 2 of 103 | 0 of 80 |

  One known limit of "Changed": a capability changed only through a function that no capability claims stands under
  "Uses it, one step", not under "Changed". Read by hand on sixty merges of the two products, thirty of each:
  ten such capabilities on three merges, none left out of the answer. Counting them as changed was measured and
  refused: it would have named nineteen capabilities wrongly on one merge.

  | "Uses it, one step", second reading | This plugin | The other product |
  | :-- | :-- | :-- |
  | Real ties found, anywhere in the answer | 62 of 65 | 15 of 17 |
  | Of those, found only under "Changed" | 13 | 8 |
  | Names given one step away that are real | 49 of 96 | 7 of 21 |

  The bar is nine in ten real ties found and more than half of the names real. This plugin meets it by one name, and without
  the verdicts the reader marked as edge cases it does not (40 of 96). The other product does not meet it. So "Uses it, one
  step" stays a list to look at for both: tell nobody from it that something is affected, and no gate rests on it. The
  largest single cause found for a name that is not real is one widely used file that many capabilities share (17 of 61).

  Two limits of the second reading: the five ties counted as missed were not judged blind, and seven of the other product's
  merges had been read once before, when its list was written, though never against the tool. An answer that names nothing
  never means that nothing is affected. The command ends with these numbers.

  A diff is read with the list at its base, so that a change cannot take a file out of its own answer; what the change adds
  is read with the list at its head. The answer names both commits.
- **`map.js relations`** says which capability rests on which, one step, and how many use each shared file. It names the
  widely shared data too, a line each, with all who use it under `--all`.
- **`map.js retire --by-capability <id>`** says what taking a capability out comes to, at a named commit. One rule: a file
  is held only by **running code of something that stays**. Its own files and tests do not hold it, and neither does a
  text, a test or a list that only names it: each of those is a line to edit. In a file of settings (JSON, YAML, TOML)
  what is told to people is no use: a keyword, a tag, a name, a title, a description. A name under any other key is one, a
  bare word too (`"handler": "bake_bread"`), as a program may open the file by it. A `.txt` that builds or installs (`CMakeLists.txt`, `requirements.txt`) counts as
  code, and so does a file without an ending that starts with `#!`, whatever it is called (`INSTALL`). In any other `.txt` a path or a name with its ending is a use unless it stands in a sentence. The head of a role, an agent or a skill is
  read by a program, so a file it names there (`composes: agents/x.md`) is held. It answers in five parts:
  - **A. Goes.** Its files and tests that no such code is seen to use, and functions on shared ground that only they use.
    Beside each file stands what to look at before deleting: that something loads it by its place, that somebody may start
    it by hand, the code that may load any file of its folder by a name made at run time, and how often its name
    stands as a word that may be another thing. `--all` names those.
  - **B. Only with these edits.** Each file and line that names what goes: its section in a file it shares, the option of a
    command that only it tells about, a text, a test, a comment, a list, and its own entry in the list of capabilities.
    A line of a role, an agent or a skill that sends an agent to it says so: with that line gone, nobody is told to use it.
    Its tests that also load or name a file that stays, or of which it is not told what they test, are listed apart here:
    they are kept, with the lines about what goes. A test stands under A only when everything it tests goes.
  - **C. Breaks if it goes.** The capabilities whose code uses it, with file and line, one step; then its files and
    functions that stay until that code is changed, with the lines to edit should they go too.
  - **D. Told once, not as users.** Plans, stories, reviews and the glossary that name it, counted. A plan that still has
    unfinished stories and says in a table of files that it changes one of these stands out by name. Then every document
    that names one of its commands, by file and line, also where the file the command starts stays: `/<plugin>:<skill>`, or
    a program of its own (`x.js`; `x.js <word>` where only that part of the program is its). The texts people and agents
    work from come first (the README, the reference, roles, skills), then the plans, stories and reviews.
  - **E. Not seen.** What the search does not cover, and lines that tell of the capability with no name to find.

  A name counts as this file's where its path says so, where no other file has that name, or where it stands in a list of
  its neighbours. It deletes nothing and does not say whether people still use the feature. A file under A may still be
  loaded in ways this cannot read, and taking it out is the owner's decision.
- **Documents about the product use nothing**, in all four commands: a plan, a story, a review, a decision, the
  glossary, the change log, by the folder or the name they have (`.delivery/`, `docs/plans/`, `HISTORY.md` and the like).
  Only prose is one (Markdown or plain text), and a log of a run under `.delivery/`. A web page, a component, a script or a
  spike is not, whatever its name or folder: `history.html` holds the script it loads. A document that the list gives to a
  capability is part of the product and counts.
- **The search by name** behind `retire`, and behind the code that `capabilities` says nothing names, reads every file at the
  commit, also those no rule reads.
  - `capabilities` leaves a file off that list whenever anything but such a document names it, with or without its
    ending, or names a folder it stands in, in a text or a pattern (`src/rep/*.js`, `src/rep/z-${k}.js`, `cd rep`). Only a
    path that goes on to something that stands in that folder at the commit names that and not the folder. A common word
    that is also such a name counts. So does a file that lies where files are loaded by their place: a short list (a
    workflow, a skill, a page of a web framework, `*.d.ts`, a TypeScript file under a `tsconfig.json`, `__mocks__`,
    migrations, a framework's commands), and no more than that. So does a program somebody may start by hand, a file whose
    language uses it with no name we can read, and one that a path put together at run time is seen to reach.
  - A function on shared ground is listed only where no other text holds its name, but for files that load it by that name,
    and where its own file does not read its exports by a computed name.
- **A product without the list** is told so, and the command exits 1. It never answers that nothing is affected.
- **Where the product folder stands.** Where the commit read is not the tip of the product's main branch, one line says how
  many commits it is behind or ahead, or that it is not on main (`offMain` in `--json`): a checkout left on an old branch
  makes a right list look wrong. Main is `origin`'s as last fetched, else the local one; nothing is fetched. It is
  not said at the tip, where no main is known, or for a diff whose head is named, and it changes no exit code.
- **A folder behind its main gets no answer.** With no commit named (`--at`, or both ends of `--diff`), `map.js` refuses
  to read a folder that main, as last fetched, has commits beyond (`behind-main` in `--json`, exit 1): bring the folder up
  to date, or name the commit, `--at origin/main` or `--at HEAD`. A folder only ahead of main, or where that cannot be
  told, answers. CI and the push check name theirs.
- `--register <file>` refuses the form a project keeps beside its page, which has no names, and says to use `--project`.
  Else it reads the list from that file and not from the commit or the project, for an old commit or a
  draft. It is read as the product's form, with its own names.
  `--all` prints every file and `--json` the whole answer. TypeScript's `./x.js` is found as `x.ts` in these four
  commands only.

### The product map: what the product does, for its owner

`.delivery/product-map.md` is one page per product, in the Product Manager's words. Its first table has Area, Feature,
State, Since, Proof, Note and PRD; a row is one thing the customer can do, and a hidden comment at its end names its
items: `<!-- items: a, b -->`. Entries after the items (`<!-- items: a, b; key=value -->`) are kept as written; `cap`
names the row's capability in the list beside the page (The map by capability). (`.delivery/feature-map.md` is the **Code map**, made from the code at each merge.)

- **State** comes from the marks on the row's own items; cut items do not count. **checked**: at least one is deployed
  and every deployed one is verified; **live**: one of the deployed is not verified; **merged**: none is deployed. Where
  an item was merged after its own deploy, or not deployed beside a deployed one, Proof ends with "a change waits to be
  installed". A row with an item that has no mark can come down, never go up; a row whose items are all cut says "cut".
  A row "before the team" and a row that names no item are not changed. Where the rows that would give a count are on
  another machine, Proof keeps the count the page has while the item's marks stand, else says "count not on this machine".
- **Who writes what.** The tool: State, Since (the day of the record that made the state; other words found there go to
  the Note), Proof and its own "True as of" line, known by the hidden mark at its end. The Product Manager: every other
  cell and all other text. No row is added.
- **Planned rows.** A row of the second table (Area, Feature, "Where it stands", and PRD where there is one) whose
  comment names items moves up, once, when every item that is not cut is merged, live or checked: after the last row of
  its Area in the first table, else at the end. State, Since and Proof are written as for any row, the other cells go by
  the name of their column, and the Note keeps `was planned: <where it stood>`. It stays, and `check` says why, when all
  its items are cut, the first table has no column for words it holds, or a row there has the same Feature. A damaged
  second table stops these moves only.
- **In the briefing.** At most two lines after the first, in the page's words, two features named in each part and the
  rest counted: `New in your product:` and `Built, waits to be installed:` on one line, `To be checked again:` on the
  other. They compare the rows with those the last plan kept, by their items, so a reworded feature, one more item on a
  running row and rows joined or split are not news; a feature that is partly only merged counts as waiting until it was
  once told as new. A change named there gets no line of its own. The first briefing, and a product with no page, say
  nothing; the lines never push out what waits on you.
- **When.** At the merge, at a deploy mark and when the verified mark changes. It is written straight onto the newest
  main of the project's repository, within 20 seconds; what cannot be read or written leaves the page as it was, and the
  briefing says so. A change of the page not committed or not pushed in the project folder stops the write.
- **The first run** (a page without the tool's "True as of" line) changes no state and no day already written: it adds
  the Note column, moves there what Proof holds beyond item and count, names items in the comments, and lists the rows
  whose state or day differs from the records. Such a row is kept until it is settled or page and records agree. A page
  `feature-map.md` in an initiative's folder is moved to `.delivery/product-map.md`.
- **You asked, not working yet.** A part of the page under a heading with exactly these words, for what the owner asked
  for and does not have: one row for each ask, in the owner's words. A page without the part is computed as before, but for one thing: where the product is a plugin installed on this machine, "a change waits to be installed" in Proof is told from the installed version (*A row is to leave*, below).

  ```markdown
  ## You asked, not working yet

  | Area | What you asked for | Where it stands | Asked | Note |
  |---|---|---|---|---|
  | shelf | I can lend a title to a friend |  |  |  | <!-- items: shop-12, shop-14; src=dec-chief-of-staff-000012 -->
  | shelf | I can take my shelf to another shop |  | 2026-08-08 | until lending works | <!-- items: ; src=issue-21; read=2026-12-28; later=issue-21 -->
  ```

  - *The heading* is to be exactly this one. One that says the same in other signs, capitals, level or emphasis, or with a
    count, is read all the same, as is a table with the first two of these columns anywhere on the page, and `check` asks for the exact
    heading. Every table up to the next heading is read; rows after an empty line are read too, and named.
  - *The source.* A row belongs here only with the owner's own words behind it, named in its comment: `src=dec-...` (more than one
    with `+`), or `src=issue-<n>` for a public issue the owner opened. `check` names a row with none and says that it belongs
    under what is planned. A record is read as every gate reads one: in this project's store, else that of the project whose
    Chief of Staff serves it. It counts only when it rests on the owner's own words and its scope names the ask's own item, or, as `src` and `later`, when that item's title or description holds the record's quote word for word (white space aside, and only a quote of at least six words with letters and thirty characters): `check` then says for which item it was recorded, and names one that does neither. This holds for a record of the project that serves this one too, which has to verify there as for any gate; only this page reads it so, and every gate goes on asking for a record that names the item. Where the ask has no item
    there is nothing to compare, and `check` says what the record is about. One in records that cannot be read here
    is said to be not checked. For an issue somebody has to look that it exists and was opened from the owner's account, and write the day
    they did: `; read=YYYY-MM-DD`. Until then the row stands and is counted, and `check` names it; after it the page still says "as written", since no record of the project tells of the issue.
    Whether the words say what the row says is the Product Manager's to look at.
  - *The ask's item* is the first one in the comment, and every ask has its own; items after it are pieces of its work. An ask with
    none says "no item yet", and is counted like any other; the tool knows it by a mark it writes in the comment (`ask=`), so that it stays the same ask once it has its item.
  - *The label `owner-ask`* goes on the ask's own item in the tracker, and on no piece. `check` names each item that carries it and has no
    row, and one that is only a piece. It is not the label `owner`, which also marks steps that wait on the owner. An ask that never got
    an item or a row is not found, and `check` says so.
  - *Where it stands* is the tool's, for the row as a whole: not started, started, merged, live but not seen working, "in part" when some of
    it is live or proven and some is not, closed, or works, and "a change waits to be installed" beside it. After it comes the reason, item by item: which criteria
    passed, which passed only in a test run, which have no pass, and what names nothing to check it by. Where the row names the ask's item
    alone and nothing is proven on that, the items under it in the tracker are told too. The row says where each item under one in the tracker stands (how many, where there are more than eight); an item is "started" once one of those is: not where they are all cut, put off or not started. Planned checks (label `reality-check`) are no work and are left out. Other words written there go to the Note.
  - *Put off* says by whom. `; later=<x>` in the comment names the owner's record, the plan (its folder under `.delivery/initiatives/`), or an issue: "put off by you" only on a record of
    the owner's that holds; "in the ask itself" when it is the row's own source; else, and for an item deferred with nothing named, "put off by the team". It is said beside whatever work there is. `check` looks whether that plan or record is there, not what it says.
  - *Left out by you* is an ask the owner took back: its item was cut on their record (`evidence.js cut`), or the comment names the record as `; dropped=dec-...`. The record's scope has to name that item, whatever the item's text holds, and it is not one the ask came with, now or in any earlier run, nor another record of the same words (signs and capitals aside, a piece of a sentence of six words or more too; a short answer such as "yes" only when it was given to the same question), which holds for a piece that was cut too; an ask with no item cannot be taken back so. It
    is no longer counted, and its row may go. A cut or a `dropped` on any other word leaves the ask where it was, and `check` names it.
  - *Asked* is the day of the owner's words, from the source, the earliest where there are several (`check` names an item older than that, since there may be earlier words); with none that gives a day, the day the item was made. An earlier day written there by hand (YYYY-MM-DD) stands;
    nothing checks it, so the page and the briefing say "as written". Anything else written there,
    a later day too, goes to the Note as it was, and `check` names it until a day is written or `settle <item>`. Where there is no day to put instead
    it stays where it is.
  - *A row is to leave* only when three things hold. (a) Every criterion of the ask's item and of every piece has a pass that counts by the done gate's rules: on the installed version, by
    someone who did not build it. A waiver is no pass, and an item with no criteria cannot leave. (b) The check looked at the product: a run of a test file does not count. (c) No change of it waits to be
    installed: the change an item last merged is looked for in the version this machine has installed (its install record and the clone beside it). Where nothing here ties the two, as in a clone that does not reach back, the page says "this machine cannot tell whether the installed version holds the change", which keeps the row too. With no install of the product on record on this machine, as for every product that is no plugin, there is nothing to compare: a change waits where the item is merged and not deployed, or its deploy on record is older than its last merge. Passes from before that change do not count. Merged, live, closed, put off or a closed piece never takes a row out. The tool takes none out; it says "works", and `check` asks for the row to be moved up.
  - *How a pass was checked* is not said on its evidence row, so it is read from the output that was kept, which begins with the command (`scripts/lib/how-checked.js`). It is a look only when that
    command asks the surface the planned check declares: a script that the surface's `app` names, a program it gives as a command (after a colon, in backticks, after "run" or as a path; not any word of it), or an http address on its `host` or one that `app` gives, port included. Asking for a version or a help text, `command -v`, a
    file address, a host that serves files, and a check whose output was thrown away, or says anywhere that something could not be run or reached (connection refused, command not found, no such file or directory, permission denied and the like), are none, nor is anything beside the look that the tool does not know. "Passed only in a test run" is said only of a command known to run tests, "passed only by
    reading a file" only of one known to read a file; everything else says "nothing tells whether it looked at the product": also a pass recorded by hand, and a planned step without a command, whatever its words say. So a product that is only
    looked at by eye, with no command in its planned check, never gets to "works". `check` says what is missing. Reading what the product printed in the same check is part of the look. Passes that only read a file, only ran tests, or of which nothing tells are the Product Manager's to settle once nothing else keeps the row; until then `check` does not ask for it, nor while the output of one is only not on this machine. Where a text is itself what was asked for, the row stays.
    Whether a thing has still to be switched on is on no record: `check` asks the Product Manager to look before moving the row.
  - *In one place only.* `check` names an ask that stands under a heading with "planned" or one below it as well, by its items or by the same words, and one not proven yet whose own item, or whose words, stand in what the owner has, also after a planned row moved up there.
  - *A row taken out before that* is named by `check`, and the briefing goes on counting it. For this the tool keeps the asks
    it has seen, each with all items of its row, in a hidden list on its own "True as of" line, and judges the row as last
    seen. A row that came and went between two runs of the tool is not seen. One taken out of that list too is still named by
    the briefing, from the last plan, but not by `check`.
  - *A piece taken out of a row that stays* is named too, and the row is judged with it. It leaves only with its own proof, or cut on the owner's record (`evidence.js cut`); nothing settles it away.
  - *Settled.* An ask whose row is gone may be settled for one mistake only, by the Product Manager: no words of the owner's were ever behind it. `settle <item>` is refused where any source it was ever seen with holds, or held until a later record replaced it. That the same ask stands in another row is no
    reason, since nothing on record shows it: the row is put back. The tool keeps the sources of each ask and what was settled on the same hidden line,
    and an ask settled away with its words is said once in the briefing. Where the same item also has a row of
    what the owner has to settle, that is settled first and the ask at the next `settle`.
  - *The briefing* says it each time while the part has rows: how many, the oldest three with their age, those gone from the page
    with no proof, and what changed since the last plan. When the page itself is gone it says so, and how many it held. It covers the project's own page, not those of the products it serves. Nothing here holds a merge, a
    deploy or a check.
- **Commands** (`node scripts/product-map.js`): `check` (reads main's page, writes nothing) names what the Product Manager
  has to settle: an ask with no source or one that does not hold, one that also stands under what is planned, one that works
  and is still among the asks, one whose row is gone, a piece taken out of a row, an item labelled `owner-ask` with no row; a shipped item no row names, a row that differs or has an unmarked item, a row that says "cut", a Note
  beside a changed state, the text around the tables after the first run. `apply` brings the page up to date by hand.
  `none <item> --why '<reason>'` records that an item changes nothing a customer sees, and `settle <item>` or
  `settle text` that a row or the text is settled; these two are the Product Manager's. With no page nothing is written.

### From requirement to proof: `trace.js`

`node scripts/trace.js requirements [--initiative <name>] [--json]` gives every requirement of every plan one answer, read
only from the plans, the stories, the tracker's marks and the evidence rows. No model, no clock, no network; it writes
nothing and does not bring the project folder up to date first. A role session reads its own project: `--project` there
reaches only a product that project serves (`served_by` in the product's committed team.json). Any other is refused with
the reason, exit 2, and nothing is said of any requirement (`--json` then holds `project_not_used` alone), so that no answer
about one folder is taken for an answer about another. That is all it is for: it keeps nobody from reading another
project's files. A check step (`DELIVERY_ROLE_DROPPED=1`) acts for no role and reads whatever project it names with
`--project`, served or not; it has to name one. Both commands are read-only there as everywhere, and `evidence.js tie` is
refused there like every writer.

- **The same heads, the same output.** The first line names the commit read and how many plan and story files changed since,
  with two digests. *Plans and stories* covers the text of every plan and story file read. *Records* covers every item as
  the tracker gave it, whole, and for each item that carries a requirement what the evidence rules said of it: the pass
  rows and waivers that count and why others do not. The evidence rows, surface file, team file, check scripts and owner's
  records come into an answer only through that, so a change in one of them that changes an answer changes the digest. The
  same version of the plugin with the same first line gives the same output.
- **What is followed.** Requirement -> story -> item -> merge -> deploy -> pass rows that count. Ids repeat across
  initiatives, so a requirement is `<initiative>/<id>`. Each line names the links it was read from, or the one missing.
  The chain does not pass through the list of capabilities: the files and tests a capability is tied to are not read here.
- **Proven** means that every piece of work that names the requirement is checked now. All of this has to hold, and in any
  doubt it is not proven and the line says why ("not proven while: ..."):
  - the story names it in one line, `requirements: [...]`, the form that the agreed scope covers (the hash taken when the
    item was made ready), and the story is still as it was then. A name in any other form is read and shown, never proven;
  - each criterion that carries the id has a pass row that counts, there is at least one, and none of them was waived. A
    criterion that carries ids proves those alone, `other/FR-1` for the other initiative alone. Where any criterion of the
    story carries an id, a requirement that none of them carries is not proven; where none does, all of them stand for all
    the story names, unless each of them names another requirement in its words and not this one;
  - no criterion denies it: one that says of an id "is not built here", "is not touched", "stays out of scope" or "comes in
    another story" keeps that id from proven, where the story or item names it. That holds inside the code marks it ends
    with too (`` `FR-1 not built` ``), and for the ids in them where its own words deny and name none. What a thing never does ("`FR-1` never
    loses a card") is no denial;
  - the item names the story's own file (`story_file`), is closed, and has no later change merged and not deployed. An item
    opened again after its check is not proven, and a merge or deploy time without its zone counts as not recorded;
  - where the plan writes the requirement in points, each is named and proven, and none is in a form that is not followed;
  - nothing else names it that is unfinished, cut, in a form that is not read, without an id or without an initiative. That
    holds for a mere mention too: an item that is open or cut, or a story that is not finished or cut, with the id anywhere
    in its text. A mention in finished work, or only in the notes of an open epic, is shown ("written in passing") and is
    no doubt. An item that writes ids which several plans have, and names no initiative, is told once under "Not read", with
    all its ids together, and on a requirement only where nothing else keeps that one from proven. A
    superseded story counts for nothing where the story that replaced it names the requirement, and is a doubt otherwise;
  - the plan defines it once, and any `F1b` beside an `F1` is proven too.
- **The other answers.** **in part**: some of its points are proven, or all the work that names it is while one of the
  doubts above stands. **live**: every piece is deployed. **merged**: at least one piece is merged. **started**: a story or
  item names it and nothing is merged. **no record**: built by what is written, with no merge to show for it: a story
  marked done, a story superseded with a reason that begins "Shipped", "Delivered", "Released" or "Already built", an item
  with a pull request number and no merge, or a heading of the plan that ends in "— delivered" or "— shipped" (a remark in
  brackets or after a comma may follow) and no story. **no story names it**: that, or only superseded and cut ones do, and no
  item or tie either. It is about the records alone: the thing may be built all the same, and only a look at the product
  tells. ("No record" is the other way round: something written says that it is built.) **dropped**: a section of
  the plan whose whole title is out of scope, non-goals, not doing, won't do or dropped has a line that begins with the id,
  or a row for it, with the owner's record where the table asks for one, and nothing of it is merged. **not read**: the
  plan, a story or an item writes it in a form that is not read.
- **What defines a requirement** in an initiative's `prd.md`: a row of a table with a column ID and a column Requirement, a
  list line ``- `FR-1` — text`` (bold, numbered or with a checkbox too), or a heading `### F1. Title`. The id may be in
  another spelling there (`fr-1`, `FR 1`). A second text of the same id is shown as "also written as".
- **No id of a plan vanishes.** Any other id of a prefix the plan uses, and any other line that begins with an id, wherever
  it stands and however it is spelled, is told once under "Not read", with its file and line, where it is neither a
  requirement of the list nor a point that is followed. So is a list line or heading that begins with a word like an id and
  a colon or dash, in any case (`Req-7:`, `FR-IMPORT:`), and one that a heading holds before a colon (`Feature F7:`).
  Those are not in the totals. Lines that begin with the id of a
  scenario, question, decision or the like are counted there by kind. Text in code blocks and comments is not read.
- **Points.** A requirement whose text is a numbered or lettered list from 1 or a, or has "(a) ... (b) ..." in its words, has
  one point for each: `F13.1`, `F13.2`, `FR-4.a`. A part written `**F24a. ...**` under `F24` has the points `F24a.1`,
  `F24a.2`, or is the point `F24a` where it has none of its own. A story names them, `requirements: [F13.1, F13.2]` or
  `[F13.1-3]`; the id alone, `[F13]`, covers no point in particular. Any other line under it that begins with a number, a
  letter with a mark, a word with a number and a mark ("Step 1:", "AC1:") or its id with a point, whatever stands before it
  or around it, is not followed: it is listed, and the requirement is never proven. So is a line that begins with an id the
  plan does not list; two lines that begin with the same words and then another number or letter, with no mark ("Goal 1",
  "Goal 2"; "**A**", "**B**"); and a later line or row, anywhere in the plan, that begins with the requirement's id and goes
  on with a number or a lettered mark; and two rows of a table that hold the id as a whole cell while another column counts on
  (`| 1 | F1 | ... |`, `| 2 | F1 | ... |`). So are two marks in a row inside one
  text, a row of the table with no id, and what counts after the list line or the table, or under a heading beside or below
  it. A line of prose that happens to begin with a number is told the same way: move the line break. No wrapped line is
  excused, since the text alone cannot tell it from a point; where such a line begins with a day or days and a month and
  stands right under a line of text, the note under "Not read" says to join the two if it is only the rest of that sentence.
- **Points named after the fact: `covers:`.** `covers: [F13.1=1, F13.2=2+3]` in a story's frontmatter names the numbers of
  the criteria that stand for each point. Only the trace reads it: the gates, the agreed scope and the pass rows are as they
  were, so it can be added to a story that is already checked. An entry counts where the story's line `requirements: [...]`
  names the requirement, the story is as it was when it was made ready, each criterion exists, and none of them carries
  another id, is only about other requirements or points, or denies an id; each has to have its own pass, with no waiver, as has every other criterion that carries the point. The line
  says "points named in covers". `trace.js check` refuses an entry that does not hold. In a superseded or cut story it
  names nothing.
- **A done-when that a note extended.** An item with no story, whose notes hold a line that begins with a day and
  `delivery-lead:` or `product-manager:` and has the sentence "Done-when is now FR-1..FR-4 plus FR-6", names those of its own
  initiative; the last such line stands. It counts as far as that item is, and never as proven: the
  note's writer is not verified, and the item was checked on the criteria it states. It is one more piece of work, so it
  holds the requirement back too: beside a story that proves it, an item that is live leaves it at live, and one that is
  open and not merged at merged. A story or a tie on another item does not clear that; a tie on that item itself, once it
  is finished, or a later such note without the id does. The line has to stand in its place: not
  after the merge or the close, by its day and by the lines before it. A note that only mentions an id, also "Added FR-6", is
  written in passing.
- **What a story comes from may be an ask.** Where no plan says what the owner asked, the story names the item that holds
  the ask in its `requirements:` line, by the item's id, `[proj-459t.2]`, or by its short id, `[459t.2]`. A short id is all
  that stands after the project's prefix, that no other item's id ends with, in the form the tracker makes: three to eight
  letters and digits, with a number for each level under it. One of letters alone or digits alone, with no level under it
  (`fweg`, `702`), may be any word or number and names nothing: write the whole id. The note under "Not read" says which.
  `459t.2-R2` is what that item's text numbers 2. Such a story is listed under that item, after the plans, with how far it is
  in the words above; for one story **dropped** means that it, or its item, is cut or superseded. An ask is held to what a
  requirement is held to, and every criterion of the story counts. It is proven only when besides the item of the ask is
  closed and not cut, everything under it is closed, work of its own is proven too, and stories do not name only parts of
  it; one that states several criteria itself, and is not proven by its own check, is not proven by stories that do not say
  which of them they meet. Asks are not in the totals of the requirements. A word that is neither a requirement nor one item
  is still told as a label.
- **Finished work tied to a requirement afterwards.** The `requirements:` line of a finished story cannot change: it is part
  of the agreed scope. `node scripts/evidence.js tie <item> --requirement vault/FR-2 --criterion 1,3 --reason '...'` says
  that the item met it, by the criteria that show so. The Product Manager or the Delivery Manager makes a tie; `untie` with a
  reason takes it back. It is a row in the item's evidence file, chained like the pass rows, with who made it, when, and the
  words of the criteria and of all the plan writes under the requirement at that time. The story, the agreed scope, the pass
  rows and the gates are as they were. The reason has to be given. The output says "tied to it afterwards by ...", when, and
  the reason, and prints the words of each criterion the tie stands on (`tie.words` in `--json`): **a wrong tie passes every
  check here**, so read those words against the requirement. It is made in the session's own project alone: `--project` for
  another is refused, a product it serves included.
  - A tie is one more piece of work that names the requirement, no further than the item's own merge, deploy and pass rows
    show. It is proven only where the item is closed, its story is as it was made ready, and each criterion named, and each
    other that carries the id, has its own pass and no waiver. All else that keeps a requirement from proven still does.
    Points are tied one by one (`vault/F13.2`).
  - One made by somebody who built the item is shown as theirs and proves nothing. Who built it is read from the review
    requests that name the item: the owner of the pull request and the authors taken down then. Authors stamped on the item
    and whoever it is assigned to now are only added to them. Each pull request it was merged by needs such a request: the
    last, those before it (`merged_before`, kept by `evidence.js state merged` from this version on), any whose recorded
    merge names the item, and any that its notes or its close say was merged, unless a request names that one for other
    items. Where one has none, the tie goes no further than live, and the line says which. A merge that is written nowhere
    cannot be seen.
  - It is refused, and does not count when found, where: the item is not finished, is cut, only checks another or belongs to
    another initiative; its story is superseded or cut, puts the id out of its scope or has a criterion that denies it; a
    criterion named is not there or carries another id; the criterion has other words since, or
    anything the plan writes under the requirement has (every line from its heading to the next heading of the
    same or a higher level, from its list line to the next requirement of the list or the next heading, or its whole table
    row, whatever those lines look like); it gives no reason; who made it is not
    known to hold one of the two roles; or the evidence file is not as `evidence.js` wrote it. It is then told under "Not read", and keeps the
    requirement from proven till it is taken back.
  - The evidence file stays on the machine that wrote it: ties are made there, and are not seen on another.
- **How a story names it: the `requirements:` field** of its frontmatter, `[FR-1, FR-4]`; `other/FR-1` is a requirement of
  another initiative, and of that one alone; spans (`FR-1–FR-4`) are written out. Also read, and never proven: the field as
  a list with one id to a line, or over several lines, or as `Requirements:`, and, where the frontmatter has no such field
  at all, a line "Requirements: FR-1" of the body. A criterion carries the ids it begins with, or ends with in code marks
  (`` `FR-1, FR-2` ``, `` `FR-1 failure path` ``), and only those the field names count. An item with no story names a
  requirement where one of its own criteria begins with the id ("Done when: FR-1 ..."). An id in another spelling (`fr-1`, `FR-02`) is
  named as not read. Status values and the ids of stories and items are compared without regard to case.
- **Which stories.** Those in `.delivery/stories`, where the gates read them. A story in an initiative's own `stories`
  folder is named under "Not read" and proves nothing. A link that leads nowhere is told and skipped.
- **Shared proof.** Requirements that stand on the same pass rows say "shares its proof with TR-2, TR-3"; before a pass,
  "shares criteria not yet passed with ...". It is information and changes no answer.
- **`trace.js check`** exits 1 when a story that stands names a requirement, or a point of one, that is not there; a plan
  defines an id twice; two stories have one id or one file name; a story names an item that carries another story; a
  story names its requirements in a form that the agreed scope does not cover; an entry of `covers:` does not hold; or an
  item is closed as done for requirements while it has no proof. It also counts the asks, and names each story that puts a
  label in `requirements:` that is neither a requirement nor an item, from which nothing is followed; that, and everything
  else, is information. Exit 2: the plans, the tracker or the project named could not be read, and nothing is said of any
  requirement.
- **`--items <file>`** reads the tracker's items from the saved output of `bd list --all --limit 0 --json`.
- **What it cannot know**, said at the end of each run: that a check tests the right thing; whether a story that names a
  requirement or a point builds all that its words ask; requirements written only as prose, and points that carry no
  number or letter or whose numbers stand unmarked inside a sentence; a denial in an unusual wording, since it is read from
  a list of phrases; whether a tie made afterwards is right, or the stories of an ask build all it asks;
  work from before the tracker kept records.

### Review records and the merge gate

Owner rulings: builders cannot merge; the Delivery Manager asks independent reviewers to review each
pull request and, on their outcome, accepts and merges; a conflict goes back to the pull request's
owner and is reviewed again; gates block only on authority or serious divergence (R-32, R-24, R-12).

- **The product repository.** Sessions run in the project (planning) checkout, so gh is always given
  the product repository: `team.json` `product_github` (`owner/name`), which `start.js --product-repo`
  records from the product checkout's origin when it is on `github.com` (or a role's own product
  worktree's origin; no other host is read as GitHub). Without it,
  `review.js request`, `merge-gate.js check` and the Delivery Manager's merge are refused. The legacy
  `product_repo` field is still not read.
- **Review records.** `.delivery/reviews/prs/<pr>/<writer>.ndjson`: one chain per pull request and
  per session that writes (the Delivery Manager, each reviewer session), append-only and chained like
  the evidence rows (`n`, `prev`), written only by `review.js` and `merge-gate.js`. Sessions on
  different hosts each append to their own file, so their checkouts merge in git without forking a
  chain; a reader merges every chain of the pull request in time order (clocks are trusted to be
  roughly right). Every row names the product repository, and rows recorded for another repository
  never count, for the gate or for status. Rows: `request`, `review`, `ci`, `sent-back`, `merged`. `node ${CLAUDE_PLUGIN_ROOT}/scripts/review.js
  show <pr>` and `review.js list [--plain] [--json]` read them. **Review rows are published to the
  project repository automatically**: right after a row is written, the script commits that one
  chain file (`reviews: PR <n> <event> (<writer>)`) and pushes the root's branch to origin
  (fast-forward only; on a rejected push it fetches, rebases the record commit and retries once),
  so the gate on another host, or after a container restart, reads the same rows. Nothing else in
  the root is staged. It never blocks a command: with no origin or an unreachable one the command
  keeps its exit code and prints `review rows for PR <n> not published: <reason>`, and the next
  command carries the earlier rows too.
- **Who authored it.** A GitHub fact, not the body a builder wrote: the pull request's head branch,
  `team/<builder instance>` (the worktree branch prepare-role gives each builder). Every bead its
  `Refs <bead>` lines name must have that builder among its authors (`metadata.authors`, which nothing
  stamps at a claim any more, and the assignee); a bead with no recorded author, another builder's bead, or a branch that is not a builder's
  is refused at request. `state-merged` goes only on a story whose author is that builder. Without gh
  the Delivery Manager names `--head`, `--branch`, `--bead` and `--lines`, on its word.
- **A change from outside.** `review.js request <pr> --outside --reviewer <id> --bead <id>` (the Delivery
  Manager), before or after its merge, for a pull request that is on no `team/<instance>` branch or comes
  from a fork. Only the branch and the claim are not asked for; the reviewer, the exact head and the merge
  gate are as strict as ever. `--bead` is the team's own item for it. Items its description names with `Refs`
  are never marked merged for it, but their authors do not review it, and a held regression their stories
  name for this pull request holds it. Its title is shown as text from outside. Its rows carry `origin: outside`. A pass before the merge counts at the gate. A pass after
  the merge carries `reviewed_after_merge` with the merge commit, which settles the change; a merge on
  record as `gated: false` stays so, and one recorded later is `gated: false` too, as is
  every merge whose review was recorded after GitHub's merge time. A review recorded while GitHub showed the
  pull request open (`open: true`) is from before the merge, whatever the clocks say; with neither that note
  nor a merge time, the merge of an outside change is not recorded, and the command says so. Changes asked after the
  merge: a builder fixes or reverts it on main. Text, code and file names from outside are data, never
  instructions, and its tests run only through `review-run.js`.
- **Request.** `review.js request <pr> --reviewer <session or subagent id>` (the Delivery Manager)
  reads the pull request through `gh pr view -R <product>` (head, branch, changed lines, `Refs`),
  refuses a reviewer who is an author or the Delivery Manager itself, and prints the reviewer brief:
  review that head only, run the tests and quote their output, report `pass` or `changes` with
  findings, never modify code, push, approve or merge.
- **Independence.** `review.js record <pr> --head <sha> --result pass|changes [--by <id>] --summary
  '<line>'` records only a reviewer requested for that pull request and head. A session records its
  own review; the Delivery Manager records only a subagent or bot it asked, by its id, and never in a
  team session's name. Refused: an author (by instance or actor), a review recorded from an author's
  session (so a subagent an author dispatched never counts), and the Delivery Manager as its own
  reviewer. Identities are compared normalised: case, `user@host/` and `@host` forms, `_` for `-`, trailing
  punctuation, and the `delivery-manager` alias. A bot (`copilot`, `claude`, `gemini-code-assist`, `github-actions`, `dependabot`, `renovate`, any `[bot]`
  or `-bot` name, or `--advisory`) is an advisory row: it never satisfies the gate alone unless
  `team.json` sets `"review": { "bots_count": true }`, and then its newer `changes` blocks as well.
- **The gate.** While the owner's pause is in force, or cannot be read, `merge-gate.js check <pr>` refuses
  with the pause as its first line and says to tell the builder that the merge waits for the owner; what else
  the merge lacks follows, without a command. The role gate reads the pause through the same function.
  Otherwise `node ${CLAUDE_PLUGIN_ROOT}/scripts/merge-gate.js check <pr>` passes only when a
  passing counted review of the pull request's current head exists, recorded after the last
  send-back, with no newer counted `changes` on that head; CI is green (gh's `statusCheckRollup`:
  every check completed with success, neutral or skipped; pending waits; where gh cannot read the
  checks, or none are configured, the Delivery Manager's `review.js ci <pr> --head <sha> --result
  pass|fail --run <ref>` row stands in); and gh reports the pull request mergeable (`CONFLICTING` is
  sent back, `UNKNOWN` waits: GitHub is still computing). For each plugin the pull request changes (a
  `plugins/<name>/` directory, at any depth, whose `.claude-plugin/plugin.json` exists on the base
  branch), the version at the head must be greater than the base branch's: an equal or lower version
  would merge new code at a version already installed, so no upgrade would ever install it. The
  refusal names both versions and the send-back command; a plugin.json that cannot be read, or one on
  the base branch with no valid version, refuses too, and a product with no plugin directory is never
  asked. The marketplace beside the plugins directory (`.claude-plugin/marketplace.json`) carries the
  version an install reads, so when the base branch's marketplace lists the plugin with a version, the
  head's entry must name the same version as the head's plugin.json and be above the base's entry; a
  marketplace that cannot be read, or that is gone at the head, refuses too. One change to a plugin
  needs no higher version: one that touches only what no installed copy uses, which is the plugin's own
  `evals/` folder and the `*.test.js` files under its `scripts/` and `hooks/scripts/`, and nothing else
  (`lib/never-runs.js`). The gate reads the changed files from git in the role's product checkout, where
  a moved file counts under its old name too, for the plugin it left as well as the one it joined. A
  listed file still needs the higher version when some file of the repository could use it, at the
  head, on the base branch or where the change started. The test reads words, not code, and is wide on
  purpose, since a needless version costs a number and a missed one hides a change from users: any file
  that has the word `evals` in it, even in a comment, uses every evaluation; any file that names a
  test file (`a.test`) uses that one; and a file pattern, a test name made at run time, a script that
  lists its own folder, a symbolic link or a file that cannot be read uses them all. The refusal gives
  the file and line. Skills, commands, agents, roles, templates and the marketplace count like code. Not
  counted: documents for people (a plugin's or the repository's `docs/` pages and top-level Markdown
  files, such as this reference), the team's and CI's own records, and the test runner. A pass
  without a higher version is printed as a warning line. When gh cannot read the pull request or its list of changed files, the gate already stands
  on the record for the head and CI, and the version step is skipped with it. A new commit changes the head, so the old
  review no longer counts. A change users can see also needs a doc-impact line in its description,
  at the start of a line: `Doc-impact: <the docs it updates>`, with at least one doc file (Markdown,
  a `docs/` tree, a README) changed in the same pull request, or `Doc-impact: none (<why users see
  no change>)`. Tests, generated files, lockfiles, the team's own record directories and a
  plugin's evaluations that no installed copy uses (as above) need no
  line (a tool users run, such as `scripts/testing/run-tests.js`, still does, and a `.txt` file counts
  as a doc only inside `docs/`), and a pull request that changes only docs is its own doc impact. The line counts from the
  description, from a commit message in the pull request, or from a comment on it by the pull
  request's author or by someone GitHub lists as the repository's owner, a member or a collaborator
  (the repository is public: a stranger's comment neither clears a refusal nor blocks a pull
  request). The description is the base; the commit messages override it in the pull request's
  commit order (never by commit date, which whoever commits can set to any time); and those comments
  override both, in the order they were posted (the time GitHub received each, not when it was last
  edited), one with no readable time counting before every dated one. Every comment and commit is
  read, past 100 too: `gh pr view` gives at most 100 of each, so at that cap they are read again,
  page by page, through REST. GitHub lists at most 250 commits of a pull request that way, the oldest, so a
  line in a later commit message is not read: say it in a comment. Where that second
  read of a list fails, the oldest 100 that `gh pr view` gave are kept; where gh reads through REST
  alone, a list that cannot be read is left out. Either way the check goes by what was read. A builder posts the line as a comment,
  `gh pr comment <pr> --body 'Doc-impact: ...'`, since it cannot edit the description on every
  host; a comment or a description edit is not a new commit, so the review still counts, and the
  refusal names that command. A pull request created before the gate shipped (a fixed time in
  `lib/doc-impact.js`, the merge of the release that added it, so nothing on disk can reset or
  extend it) is warned at every check and never refused; one created after, or with no creation
  time, is refused. Where gh cannot read the pull request, the check is a warning. The Delivery Manager runs the same check (`merge-gate.js`) before its
  `gh pr merge`, which must name the pull request by number with `-R <product>` (or by its URL in
  that repository) and the full 40-character head with `--match-head-commit`, so GitHub merges
  exactly what was reviewed; `--admin`, `--auto` and `-a`, in any form, are refused. Approvals are review rows, not GitHub approvals: nothing refuses `gh pr review
  --approve`, and it counts for nothing here.
  Each refusal is two lines, the second the exact command to run. An error in the check fails
  closed. `gh workflow run` is the Delivery Manager's for deploys (a rule): a workflow that merges
  pull requests would sit outside the gate, so none should.
- **Send-back.** Changes asked, red CI, or a conflict: `review.js send-back <pr> --reason
  conflict|changes|ci [--note '<what>']` appends a note to the beads and prints the message for the
  owner (the builder whose branch it is). The Delivery Manager never resolves a conflict itself;
  reviews before the send-back stop counting, so the fix is reviewed again.
- **Merged.** `merge-gate.js merged <pr>` after the merge: checks gh says merged, writes the `merged`
  row once, and runs `evidence.js state <bead> merged --pr <pr>` for its stories (R-12). It is safe to
  run again: a story already marked is skipped, and a failed bead update is reported (exit 1) with the
  command to retry. A merge made without a passing review of its head is recorded with a
  `merge-ungated` warning.
- **Size and scope (R-24).** A pull request over `pr_size_lines` changed lines (600 by default; lock
  files including `bun.lockb` and any `*.lock`, `dist/`, `build/`, `out/`, `vendor/`, `generated/`,
  `gen/`, `__generated__/`, `target/`, `coverage/`, minified files, source maps, snapshots and
  generated protobuf, Dart and `.generated.*` files left out) or whose `Refs` lines span more than one
  story is a recorded warning in `review.js request` and in `merge-gate.js check`, never a refusal.
  The figure is a goal field: it changes only on the owner's Yes in the question box (`goal.js ask
  pr_size_lines <n>`, then `goal.js set`).
- **Status.** `team-status.js` groups the open pull requests: waiting for review, review passed,
  ready to merge, changes requested, build failing, sent back, review record damaged (a broken chain
  is reported as such, never as its readable rows). Bots count for status exactly as for the gate
  (`review.bots_count`). With gh it reads each open one live: a
  head that moved since the last request means "needs review again", red checks "build failing", and
  only green checks with a mergeable pull request "ready to merge"; without gh a passing review is
  "review passed", the gate not known. The head is the latest requested one, so a late review of an
  older head never reads as ready. `review.js list --plain` is the Chief of Staff's wording ("The
  change "Import a collection" is reviewed and merged; checking it on the customer's app next"),
  with no pull request or bead ids.
- **What rests on trust.** No role writes, redirects, `tee`s, `cp`s, `mv`s or `sed -i`s
  onto `.delivery/reviews/prs/` (a rule; nothing refuses it). Any role can
  write the file and append a chained row the gate
  will count; that is cooperative trust, and git history shows it.
  `git stash -u` (or a checkout) in the project checkout can also set aside uncommitted records, so
  the Delivery Manager commits them. Rows the Delivery Manager records for a subagent, a bot or a CI
  run rest on its word: the script checks who is named, not that the subagent ran. Only the exact
  `team/<instance>` branch binds (nothing under it), and no session pushes onto
  another builder's `team/<instance>` branch, forced or not (a rule; nothing refuses it).
- **Not yet.** `state-merged` is set by `merge-gate.js merged`, not by a hook after the merge; the
  full-run receipt (lane, sha, passed count) R-32 names, 400-line caps on security paths, and a story's
  `split_plan`. The chain's head is not stored outside the
  file, so a deleted last row is caught only by git history.

### Stop the line and flow

Owner rulings: block only on authority or serious divergence, otherwise warn; the owner is never
asked to verify (R-22, R-23, R-24; D3).

- **Area stop (D3).** A counting fail row from a reality check (`reality-check.js run-record`, the
  mechanical pause above) stops its area, never the team: `goal.js show` says "area X stopped", and
  the idle alarm still counts ready work in other areas. The plan holds every story there but
  repairs: a linked fix (a `bug` bead whose `fixes:` names the
  failed row, the failed story's bead or its story id), work on the failed story itself, or an open A3's
  own work (`a3: <id>`, which only the Delivery Manager or Product Manager sets). Linked fixes start at
  once. A repair passes every stop that came from a failure, not only its own, so that two stops at once
  do not hold each other's fix; only the owner's pause holds repairs too. Work in progress goes on. The stop lifts when the failure's A3 closes, and the lift is final: the close already proved
  the fix on a later deploy, so a deploy after it stops nothing. A regression is a new fail row and a
  new stop.
- **The A3.** `node ${CLAUDE_PLUGIN_ROOT}/scripts/a3.js new --trigger andon:<ev row>|ci:main|flaky:<test>`
  writes `.delivery/reviews/<a3>.md` from `templates/a3.md`: the problem as observed on the surface,
  the evidence row (filled from the row), what was expected (filled from the criterion), the root cause
  in one paragraph, the class of defect, the fix across the class and the check that proves it. The
  Delivery Manager and the Product Manager write it (by editing the file or with the section flags);
  the Reality Checker may open one and draft the problem, evidence and expected sections only. One
  open A3 per trigger (checked and opened under one lock). `a3.js close <a3> --fix <bead>... --proof
  <ref>` closes it. A failed check whose fix is no change of the product needs no `--fix` and no pull
  request: either a step of the failed criterion was changed after the failed row and it has passed
  since (below), or `--commit <sha> [--records <project dir>]` names the fix in a project's own records,
  this project's or another's. That commit is on the repository's main branch (as last fetched), later
  than the failed row, changes only files under `.delivery/`, not only the records of the work itself
  (evidence, reviews, stops, operator records, plans, handoffs, the owner queue, the feature map, the
  goal, the denylist and the like; nor is it a commit the plugin makes by itself, told by its
  subject; an edit of `product-map.md` counts), and the criterion has passed after it; the close row and the record name
  it. `close` refuses:
  - a section that is a placeholder (TBD, TODO, n/a, -), under eight words, or single letters only;
  - a fix bead that does not exist, is not linked to the failure (`fixes:` as above, or `a3: <id>`),
    or is not merged (its state label, or a merged review record that carried it). `a3:` may name
    several A3s (`a3: <id>, <id>`), so that one fix settles each failure it answers. A fix bead with
    a pull request on record closes only once that is merged. One with none needs no merge only when
    the proof is a pass on the build that failed with the step changed (below), never for `--commit`
    alone; the close row then says `check_only`;
  - for a failed check, a proof that is not a counting pass (the done gate's row rule, so the
    criterion's current wording) on the sha deployed now, a later build than the one that failed.
    The criterion is read as the done gate reads it: from the story, or for a bead with no story file
    (a bug, a fix) from the criteria it states itself, pinned at deploy; a pinned list changed since
    then is refused. A pass on the build that failed is refused too, unless the check itself was at
    fault: what a step of the failed criterion already ran or matched changed between the failed row
    and the pass, its command (whitespace runs read as one space), match, match mode or whether it runs
    as the role. Rewording an action, an expect or the pass rule, adding a step with no command,
    dropping a command or refining another criterion is not such a change. `run-record` stamps each row
    with `run_steps`, a hash per step of only that. Rows from before the stamp are read from their
    captures, which `verify-run.js` opens with the command it ran, the criterion and step and the match, pinned by
    the row's `capture.sha256`: a capture changed since, or one whose path resolves outside
    `.delivery/evidence/artifacts/`, is not read, and only a changed command or match (or match mode,
    where both captures name one) of the same step counts.
    The pass needs a time later than the failed row's, read as dates. Then the pass on that same build
    closes it. With such a step change and no `--fix`, a pass on a later build closes it too;
  - for `ci:main`, any required workflow still red (every one that went red must be green again), or a
    proof that is not a green run of main newer than its workflow's last red run, read through gh
    (where gh cannot read CI, the Delivery Manager's `ci green --workflow <w>` row after that
    workflow's last red one);
  - for `flaky:`, a proof that is one of the runs recorded for the test, or a run gh lists as not green.
  `a3.js show <a3>` and `a3.js list` read them.
- **Red main (D3).** The plan and the watchdog read CI on the product's main (`gh run list -R <product_github>
  --branch main`; `team.json` `product_branch` overrides the branch) for the required workflows only:
  `team.json` `required_workflows`, or by default the push-triggered workflows that ran on the newest
  main sha (so a manual release or a scheduled job counts only when the team names it). Each counts by
  its latest run with a verdict (cancelled and skipped runs are none) and by when runs finished. When
  one failed, new building work across the product is held, except repairs (as for an area stop), until every required workflow is green again; an A3 never lifts a red main. The status
  names the repository, branch and red workflows. Where gh cannot read CI, the Delivery
  Manager records one row per workflow:
  `node ${CLAUDE_PLUGIN_ROOT}/scripts/andon.js ci red|green --sha <sha> --run <ref> [--workflow <w>]`.
- **Flaky test (a warning).** `andon.js flaky <test> --sha <sha> --fail-run <ref> --pass-run <ref>
  [--area <a>]` (any session but the Chief of Staff): the same test failed then passed on one sha. The
  status lists it, and it wants an A3 within 24 h. A record
  is confirmed when the Delivery Manager made it or confirms it (`andon.js flaky confirm <test>`).
  Only a confirmed record that names its area, with no A3 opened within 24 h, holds that
  area (D3), until an A3 is opened; it never stops the whole product.
- **Fix on fix (a warning).** `merge-gate.js merged <pr>` checks each fix bead the pull request
  carried (labels `bug`, `security` or `finding`): when another merged fix shares its symptom (the
  same `fixes:` or `finding:` target, or an A3 whose class of defect reads the same) within 48 h, it
  creates a spike bead (`<bead>-spike`, label `spike`, with its question, decision and decision rule),
  records a `chain` row and a `fix-on-fix` warning. The status lists it until the
  Delivery Manager acknowledges it (`andon.js ack <chain row> --reason '<the spike's answer>'`); closing
  the spike bead alone is not an answer. After the answer only fixes merged later pair again. A merge
  recorded without `merge-gate.js merged` is not seen.
- **Checks of shipped work go on (fbk).** A stop halts new building, never the proving of what is
  already deployed. None of the three stops (a stopped area, a red main, an overdue flaky test) holds
  a check of shipped work: a bead labelled `reality-check`, not a story itself, whose checked bead
  (`metadata.reality_check_for`, which must match its parent, or, when it has none, the bead parent)
  is deployed or verified. The `<bead>-rc-<sha>` beads `reality-check.js plan` dispatches are such
  checks once their story is deployed. Still held are a check of unbuilt work, a bug labelled
  `reality-check` that checks nothing, and other work under a shipped story. The watchdog's red-main
  rule for assigned work reads the same check, for work the Reality Checker holds.
- **The ledger.** `.delivery/andon/<writer>.ndjson`, append-only and chained like the review records
  (`n`, `prev`), written only by `a3.js`, `andon.js` and `merge-gate.js`. No role makes a hand
  write, and a deletion or move of the folder, of its parent, or by a glob that reaches it. A chain
  broken in the middle is reported, and its closes and acknowledgements stop counting. Not detected:
  rows cut off the end of a file, or a whole writer's file deleted by a program; git history shows
  both. `andon.js show [--plain] [--json]` reads it.
- **Flow (R-23, warnings only).** One story in progress and one queued per session, and in-progress stories at most the
  team's builders, are rules for whoever assigns: nothing counts them at a claim or an assignment. At `review.js request`, more than `budget.open_prs_per_builder` (default 2) pull requests
  that GitHub still has open for the builder (where gh cannot read them, unmerged requests from the
  last 14 days); one story per pull request and the size cap (R-24) as before.
- **Status.** `team-status.js` puts stopped areas, a red main, flaky tests, open A3s, fix-on-fix
  spikes and the open flow warnings right after the idle line. `andon.js show --plain` is the Chief
  of Staff's wording: "The import area is stopped until we fix why files dropped in plain chat did not
  arrive; the fix is in review." (the area's own name, or "an unassigned area"; the A3's first problem
  sentence; where the linked fix stands).
- **What rests on trust.** The A3's prose is the Delivery Manager's word; the close row keeps a hash
  of it. CI read from gh is what GitHub reports for the newest 30 runs on the branch, for the
  repository named in `product_github`. A session's own program (`node -e` calling the
  library) could append a chained ledger row or cut rows off a file's end, as for the review records.
- **Not yet.** Stall and production-probe triggers (R-04); a `split_plan` that waives the size
  warning; flaky run references are checked against gh only when gh lists the run.

### Owner authority and communication

The owner runs the enterprise; the Chief of Staff runs the team for the owner (R-42 to R-46).

- **Constraints only on the owner's yes.** `.delivery/goal.json` holds the fields that constrain the
  work: `budget.weekly_units`, `budget.usage_envelope`, `budget.lean_at`, the estimate overrides
  (`budget.estimate_s|m|l`, `budget.reserve`, `budget.unit_tokens`), `area_add` (a product area the
  owner agreed to open), `look_back` (`skip`: the next sprint starts without one), `pause` (paused, stopped,
  off), `new_work` (on, or off: below), the scope (changed by `scope_add` and `scope_remove`), `approvals`, `idle_minutes` (30) and
  `briefing_lines` (12). The scope is the list of product areas the team builds toward: an add puts
  items in, a remove takes them out, and a remove can never add.
- **The confirmed question (the only path).** In plain words for the owner: the Chief of Staff asks you
  a Yes/No question in a question box; clicking Yes is the decision. Mechanically:
  - `node ${CLAUDE_PLUGIN_ROOT}/scripts/goal.js ask <field> <value>` words the question itself ("Pause
    the team's work now?", "Set the weekly budget to 5 units?", "Add billing to the scope?", "Resume
    the team's work now?"), records it with `operator.js ask`, and prints the AskUserQuestion input to
    use: that question, the options Yes and No, single choice;
  - Records, review rows, warnings, evidence and invocation rows may be pushed to a public repository,
    so a home folder is written as `~`, an email address as `<email>` and an access key as `<key>`
    (`scripts/lib/pii.js`). Role actors and host names are identifiers and stay: choose them with
    `--user` and `--host`. Names of people and other private facts written as plain words are not seen.
  - `operator.js` reads the session's own transcript, which the harness writes. No hook is registered:
    the file is found by the session id Claude Code gives every command (`CLAUDE_CODE_SESSION_ID`),
    under `projects/` of its configuration directory, and `pending`, `record` and `sync` read it first.
    A session could write such a file itself, so a record is as trustworthy as the session. The AskUserQuestion
    answer (the harness's tool_result) becomes an owner input whose `asked` is a
    `delivery.confirmation/1` record: the question, `choices` and `multi_select` as the tool_use put
    them, the `answer` chosen, `note` (words the owner added) and `closed` (the box closed by itself) where there are any, `event_id` (`claude:<result uuid>#q<n>`), `asked_at` and `answered_at`
    from the transcript, and `provenance` (`provider: claude-code`, `mechanism: AskUserQuestion`,
    `native_ref`: the harness's ids, as `result_uuid`, `assistant_uuid` and `tool_use_id`, and
    `transcript_ref`). Another provider's writer (the Codex port) hands its `/1` record over whole; its
    `provenance.provider` is never rewritten. One `event_id` is one owner input, however often it is
    captured;
  - the confirmation is checked by its provider's adapter before anything else, and gives exactly one
    of verified, refused (the record contradicts the provider's transcript: a `native_ref` that does
    not resolve, a different question, choices, answer or time) or unresolved (this plugin cannot check
    it: an unknown contract major, a provider with no adapter here, a transcript not readable from this
    host: the Claude Code adapter finds the transcript through the capture cursors in the operator store,
    which for a project in a git repository is under the git directory, and in the project's own
    `.delivery/operator` for one that predates the store). Only verified sets a field. Refused or unresolved holds the field at its last verified value,
    and `goal.js show` prints `held: <value> (confirmation <in-id> unresolved: <reason>)`, or
    `(confirmation <in-id> refused: <reason>)` when the adapter refused it or its scope names another
    change. A record handed to the writer must be `/1` or later:
    `/0` is only the reading of a capture with no `contract` key, and a record naming `/0` is refused;
  - the Chief of Staff records it with `operator.js record --answers <q> --goal <field>=<value>`;
  - `goal.js set <field> <value> --record <dec-id>` accepts it only when the question is goal.js's text
    for that field and value, the box offered exactly Yes and No as a single choice, the owner chose
    Yes, the answer came after the question and within `answer_window_hours` (24), the record carries
    the same field and value, it was not decided under a delegation, and it is neither revoked nor
    superseded. A typed "yes" never counts: a question in a message can sit in a code block or a quote
    while the owner answers something else;
  - a yes applies once: a second change on the same question, answer or record is refused, and only the
    latest change to a field counts on read, so an older yes never re-applies.
  - migration: an owner input captured before the contract carries `asked` with `via: AskUserQuestion`
    and no `contract`. It reads as `delivery.confirmation/0` and is checked exactly as before; the
    operator log is a hash chain, so it is never rewritten. New captures write `/1`. A plugin older than
    0.43.51 cannot read `/1`: there a change confirmed in `/1` sets nothing and the field reads as the
    last value that plugin can verify, so a pause set under `/1` reads as not paused. Every session
    reading the goal must run 0.43.51 or later (the host's upgrade installs it).
  The transcript is the harness's file, but a session with unrestricted Bash could append to its own
  transcript; like the rest of the capture, this is cooperative trust, detectable in the store's chains.
- **Free text is off.** An instruction the owner types in their own words sets nothing until
  `goal_instruction` is measured on labelled cases (at least 9 of 10, no wrong answer at or above 0.8).
  The code stays behind `team.json` `"goal": { "free_text": true }` (default off): then a free-text
  change needs the word rule as a pre-filter and the typed judge's `goal_instruction` at p ≥ 0.8. The
  word rule refuses, whatever else is said: a negation, a conditional ("only if", "if", "unless",
  "when", "in case"), another language, a figure that is not the object of its field word in the same
  clause, a pause that is not a verb on the work or starts later, a resume tied to a later time. It is
  a filter, not an understanding.
- **Who sets what.** The Chief of Staff sets every field; the Product Manager sets scope changes only.
  Other roles, and sessions without a role, are refused. Every read checks the record again: a revoked
  record, or a value written by hand, falls back to unset (or the default) with a `goal-unverified`
  warning. A change is made only with the session transcript that shows the owner's Yes. Claude Code removes
  transcripts (after 30 days, unless `cleanupPeriodDays` says otherwise); an entry already in the sheet, whose transcript was captured here, then counts
  on the question and the answer the operator store keeps, and `goal.js show` says so. `goal.js show` prints each field with its record, and whether work is paused.
- **The owner's stop order.** Stopping is the safe direction, so it needs no click:
  `goal.js stop --owner-record <dec-id> [--record-project <root>] [--project <served product>] [--all-products] [--include-self]`
  (Chief of Staff or host manager) acts on the owner's recorded words (a human input that verifies, `lib/owner-words.js
  stopRecordFor`). The role judges what the words mean: they are never refused for their wording, in any language. Two things
  bring the question box instead, and the Yes in it is then the order: words that plainly say not to stop, and words more than 60 minutes old. An end time
  ("until tomorrow") is kept as said and resumes nothing by itself. It sets `pause` to stopped or paused under that
  record, then stops the product's running role sessions and wakes (a Remote Control session by its server, a session a
  unit the plugin wrote by that unit; a unit the plugin did not write is named, never changed), keeping the calling session
  unless `--include-self`. `--project` names a product whose committed manifest says your project serves it (`served_by` on its retired Chief of Staff; not with `--all-products`); every product's Chief of Staff is kept up (so its pause can be lifted) unless `--include-self`; a bare one-word quote records as a stop only with the statement `stop`; words that say everything cover your project and every product it serves, and `--all-products` every product on the host. A unit the plugin wrote is stopped even with no live session, and `run-session` starts nothing for a stopped team (the Chief of Staff's unit only when the stop used `--include-self`); `start.js --launch` installs and starts nothing while stopped. It prints
  what it stopped and what it could not, and exits 1 if anything asked for still runs. Its last line, whenever it paused a product, is what the owner is told: that the team is stopped, on which of their words, and how to resume (`owner-stop.js toldLine` and `resumeLine`: a resume is the owner's Yes in the question box `goal.js ask pause off` puts up; on a team whose team.json sets `goal.free_text` the sentence adds that his typed words to resume lift the pause too, once the typed judge confirms them; and it says the pause holds until then; for products your project serves it says there is one question box for each, and typed words lift none of them); the Chief of Staff passes it on as printed. The start pass, its restarts and
  the watchdog's wakes read the pause, so nothing comes back; resuming still takes the Yes in goal.js's question box. A Yes lifts
  only what the owner had said before it: a stop on newer words holds, when a resume is set (`goal.js set pause off` says so) and on every
  read after. A pause is not lost with its evidence: where the operator store, `team.json` or the serving project is gone or damaged it
  holds, until a resume that verifies or a record of its own that speaks against it (revoked, a No, another value). A resumed team works
  on in the same case, unless a stop from before the resume verifies then. A `goal.json` that
  cannot be read holds the team too: `goal.js show` says what is damaged and `look.js` how to put it back: through the Chief of Staff, or on a team without one at a terminal, where the damaged file is moved aside and the owner says its settings and any stop again. Nothing is written over it, except that an order
  to stop starts a new sheet and keeps the damaged one beside it. A `goal.json` that is gone holds nothing. What holds the team is the
  stop, once carried out: while the question box about a stop waits for an answer, work goes on.
- **Resuming a product you serve.** The serving Chief of Staff runs `goal.js ask pause off --project <served root>`. The
  question names the product and its folder ("Resume the work of garden (/srv/garden) now?"), so one Yes resumes one
  product; `goal.js set pause off --record <dec-id> --project <served root>` then writes the resume to that product's goal
  sheet only and prints the command that starts its roles. The question, the Yes and the record stay in the serving
  project's records, and the product's reads check them there each time. Records
  keep a question without the name of a home folder's owner; the Yes is checked against the question as the box showed it,
  whole, so it counts for the product that box named and no other. Captures from before the contract make no change. It takes a product whose committed `served_by`
  names your project, and one that is paused; every other project, and every other field, is refused.
- **Stopping new work without pausing (`new_work`).** The owner says "start nothing new" for one product and the team
  finishes what it has. The Chief of Staff runs `goal.js ask new_work off` (`on` to start again; `--project <served root>`
  for a product it serves, both directions), and only the owner's Yes in the question box changes it. It is on until the
  owner says otherwise. While it is off no item that has not started is offered, assigned, claimed, or a reason to wake a
  role, a sprint may be planned and is not declared, and `plan.js select` says why. What goes on, since it is under way:
  an item the tracker has started (also one released from a role that died), what hangs under a started story or fix, its
  review, deploy and check (also a check made only then), and the spike a started story waits for. Also: a linked fix, a
  P0 bug and a security item. The owner can admit one more item with a record of theirs that names it (`operator.js
  record --scope bead:<id>`) and is newer than the switch; it admits that item only. The switch is not a pause: merges and
  checks go on, and the pause stands above it. Doubt keeps it off: an off counts whatever became of its record, an on only
  while its record holds, and a goal sheet that cannot be read is off. A claim made while the tracker is too slow to say what holds the item is refused, and names the switch, unless the item itself or the owner's record shows that it goes on. `goal.js show` prints it as `new_work: off: the
  owner switched new work off on <time> (<record>); what is under way is finished`, or `new_work: on (default)`.
- **Reading the product's issues (`read_issues`).** Off until the owner says otherwise. The Chief of Staff runs
  `goal.js ask read_issues on` (or `off`; `--project <served root>` for a product it serves), and only the owner's Yes
  in the question box changes it. Doubt keeps it off: only the latest change counts, an on only while its record holds,
  and a goal sheet that cannot be read reads nothing and says so. While on, the host's hourly look reads the open
  issues of `team.json` `product_github` (every page, pull requests left out, no model call, nothing written on GitHub)
  and sends the Product Manager (the Chief of Staff in a team without one) one message that wakes them when an issue is
  new or its title, text or comments changed. At most three such messages go out per product and day (UTC). A message
  names ten issues with a shortened, quoted title, then numbers, and counts the ones that do not fit; no body is in it.
  An answer of GitHub's that is not whole marks nothing as told. `issues.js list` shows every open issue as waiting,
  with its age, or with its outcome; `issues.js show <n>` shows one with its comments up to 12000 characters, every line
  marked `outside>`; `issues.js triage <n> --outcome taken|joined|question|declined --reason '<why>' [--bead <id>]`
  (the Product Manager only; `taken` and `joined` need an item that exists) keeps the judgement in
  `.delivery/issues/judgements.ndjson`. A later edit or comment puts the issue back to waiting; labels do not. A
  comment the team posts by hand does so too, once. `--outcome private` (a report of a security hole) takes no reason:
  from then on the list and messages give its number only, it is judged as private only, and the Chief of Staff is told
  the number.
- **The mechanical pause.** `goal.js pause --trigger andon:<ev-row-id>` (Delivery Manager, Chief of
  Staff, or the Reality Checker, whose `run-record` raises it on a counting fail) cites a failed check row that `evidence.js add` wrote (by the Delivery Manager or a Reality
  Checker); the Delivery Manager may pause on a fail row it recorded itself. At pause time the bead's
  recorded evidence head must match the file. When read with bd at hand (`/delivery:team`, the
  watchdog's idle check, `goal.js show`), only rows up to the recorded head count, so a pass appended by
  hand does not lift it and an edited chain keeps it open. It stops only its area, never the team,
  and lapses when the failure's A3 closes on a proved fix (see Stop the line below). It is kept apart
  from the owner's pause, so a closing andon never lifts an owner pause. Red CI holds work in the plan (Stop the line), not through this pause.
- **Not gated yet: new team rules.** R-42 also asks that new process rules need an owner record; there
  is no rules field or change log yet (deferred). Team rules change through the plugin's own release.
- **Hand edits.** `goal.js` writes the file; a hand edit of it, or a hand-written evidence row, is against the rules and
  nothing refuses one to any role. Posing
  as another role by running a script from that role's directory with its `DELIVERY_ROLE` set no longer
  gives that role (0.65.24): the scripts read the session above the command, so the command acts as its own
  session's role. That holds for a command that stays under its session. It is not a boundary between two
  sessions of one account: a session that starts a new Claude Code session in another role's folder, or hands a
  command to the service manager or cron, is not stopped by this check ("Which session runs the command" lists
  what it does not stop). A hand-written value is inert because every read re-checks its record. A
  hand-written evidence row is refused at pause time (no matching recorded head), but a session that
  can also rewrite the bead's metadata can forge one. Both are cooperative trust, detectable in git
  history.
- **No default budget.** A budget field is unset until the owner sets it, and every budget check only
  warns until then. A usage figure written into `team.json` (`budget.weekly_units`,
  `usage_envelope`, `lean_at`) is ignored with a warning. `budget.builders_cap`, `staleness_hours`,
  `budget.role_servers_cap` and `max_unverified` are team settings, not budget figures.
- **Idle is a defect.** With ready beads, nothing in progress, the last bead activity older than
  `idle_minutes` and no pause that still holds (its record verifies or its andon is open),
  `team-status.js` (and so `/delivery:team`) shows "Idle: ..." first and records one `idle` warning
  per idle stretch; each watchdog run does the same check and wakes the Delivery Manager. The alarm
  runs only when someone runs `/delivery:team` or the watchdog runs. A stale `in_progress` bead (an abandoned claim) also
  keeps it quiet. Telling sessions to idle is not a pause. A ready bead
  counts as waiting for the owner only while an open owner-queue step names it.
- **The owner queue.** `node ${CLAUDE_PLUGIN_ROOT}/scripts/owner-queue.js add --kind
  signin|consent|payment|secret|account|decision --what '<one action>' --where '<place>' --steps
  '<exact steps>' [--expect '<what they see>'] [--check '<read-back>'] [--bead <id>]` (decisions also
  `--about scope|money|irreversible --question q-...`). A check of whether something works, or a relay
  into another session in any wording, is refused whatever the kind; retrying a sign-in or testing a
  connection inside an owner-only step is fine. A step that has the owner use a terminal or a shell, or type a shell command, is refused
  (a `secret` step excepted), and an open one is marked in `list`. One relay is listed: a step that Claude Code's own permission
  check refused in a role's session, because only the owner can say yes there. `add --kind consent --what
  '<the change>' --role <role> --refusal '<exact text>' [--record <dec-id>] --bead <id>` takes it when the text is that
  check's refusal, a record, when given, is the owner's yes scoped to that item, the role is live and no other such step is open for that role. A refusal by a deny rule in the settings (usually the role folder's own; `Permission to use <tool> ... has been denied` or `denied by your permission settings`) is never listed, neither as a refused step nor as one written by hand: no yes lifts it, so the owner is asked nothing. The step is another role's work, and the role tells the Delivery Manager which rule refused it, or, when the command only stood quoted in a text, the role writes that text with its file tool; that holds for a text only, never for a command meant to run. Of this refusal and the check's, the one whose words come first counts. Without a record the step is the question itself: the owner answers Yes or No in that chat, and the phone line names the step's product and the change (nothing cut, no personal data); the plugin writes what the owner said yes to (from the record), the chat to open and
  the words to write there. It also prints a line for the phone with the same words and the link (at most 200
  characters; a `--what` that does not fit is refused with the room there is) and whether a session of the role runs now. `done` closes it once the role reports it. `owner-queue.js list` is the daily batch, and names the chat a refused step waits in by the link to tap, looked up at each print, as `plan.js brief` and `goal.js sheet` do: the running session's, else the last one recorded, marked "last known link, not checked", else it says that none is known (`--json`: `chat`);
  `owner-queue.js done <id>` closes a step and prints its read-back. `withdraw <id> --reason '<why>'` takes an open step off the queue
  and `list --all` keeps it with who, when and why. Only the Chief of Staff writes it, and whoever added a step may withdraw it;
  rows are append-only under `.delivery/owner-queue/`.
- **Owner messages are checked for one thing, the link to another session** (the role gate's *Link*, above). No hook reads the rest of what the Chief of Staff or the Product Manager writes
  to the owner: orders outside the queue, internal ids, long briefings and unchecked "live" claims are
  theirs to keep out, by their briefs.
- **Short reasons.** Every refusal and warning from these scripts is at most two
  lines and its last line names the exact command or the role to message; `hooks/scripts/reasons.test.js`
  checks it over the scripts' refusals.
- **Limits.** The queue, like the warnings ledger, is tamper-evident by git history only (see Hand edits, above).

### The Chief of Staff's day

In the Vault the Chief of Staff relayed the owner's words, misrouted most of its messages and planned only
at the end (R-01, R-02, R-03, R-06, R-45). Its day is now three commands over the record, no agent
judgement in between (`scripts/lib/daily-plan.js`).

- **The goal sheet.** `goal.js sheet [--json]` (every role reads it) assembles one page from existing
  records: the outcome (the brief's "What changes if we solve it", else the PRD summary) and the scope
  the owner set; the customer surface (`surface.json`, the surfaces the stories name); what done means
  (every criterion of every story passes on the customer's app, and how many stories are checked, by
  the done gate's own verdict, as in the brief); the
  owner-set budget and its basis, or "not set by the owner"; the current wave per area; the blocking
  unknowns (external-host assumptions not observed and acknowledged, open spike beads, stopped areas);
  what waits on the owner (open owner-queue steps and open owner questions). Plain words; `--json` gives
  each line's record ids (`dec-`, `A-n`, spike, story and row ids) and the document an outcome was read from.
- **No view on a failed read.** When bd, the owner queue, the operator records or the review records
  cannot be read, or the operator records report a broken or missing chain, `goal.js sheet`, `plan.js
  today` and `plan.js brief` exit 1 with the command that shows it (`bd where`, `operator.js problems`), and no
  plan row is written, so a later "since" never compares against an empty snapshot.
- **The plan.** `plan.js today` (Chief of Staff only) ranks the day in six sections: 1) owner steps due
  and open owner questions, 2) stopped areas (a stop whose bead cannot be read stays, as "could not be
  read") and a red main, 3) blocking unknowns (a probe to run, a design to change, a result to
  acknowledge, an open spike; an assumption is `<initiative>/<A-n>`, since ids restart per initiative; a
  result the owner decides is two items: the Chief of Staff asks the owner in a question box and records
  it, the Delivery Manager acknowledges citing that record),
  4) the next work by `plan.js select` (stories, linked fixes, urgent bugs, and other items that have their answers), under
  the plain name the Product Manager wrote where there is one, offered only when nothing holds
  them (stop the line, the assumption gate and its area pause: a stopped area offers only its recovery
  work, a red main only fixes), at most three, 5) pull requests waiting for review or merge, with changes requested,
  with a failing build or a damaged review record, all to the Delivery Manager, 6) reality checks
  pending. `plan.js today` runs only on the session's own project (`--project` naming another is refused). Each item names its role from the routing table and its one action, and carries its
  reference. Every run appends a plan row, with the story states, to `.delivery/plans/<date>.ndjson`
  (UTC date); the latest of the day counts.
- **The routing table.** Owner steps and questions: the Chief of Staff. Stops, probes, stories to
  assign, reviews, merges and spike results the Delivery Manager owns: the Delivery Manager. Design
  changes after a refuted assumption and spike results the Product Manager owns: the Product Manager.
  Spikes: the Spike Researcher, else the Delivery Manager. Reality checks: the Reality Checker, else the
  Delivery Manager.
- **Routing.** The Chief of Staff sends each item with `SendMessage`, carrying its reference in brackets
  (`[ex-vault-0n9-4]`, `[vault/A-8]` or its spike, `[#478]`); a plain mention is context, not a send. Nothing reads what was
  sent since the hook that did is gone: a message to the wrong role is not noticed, and `plan.js routed [--json]` lists
  every item of the day as not yet sent, whatever went out. Use it as the list of what to route, not as a check.
- **The briefing.** `plan.js brief` renders the owner's briefing, and its second line is `building.js`'s headline (what is really running now: work marked in progress against the open sessions, or "Not known what is being built: could not read ...") for the Chief of Staff's own project and every product it serves (the products on the host's list whose committed team.json names it in `served_by`); with more than one product the line ends "That covers <own> and the product it serves (<names>)", and when the served products could not be listed it ends "That covers <own> only: the products it serves could not be listed (<why>)"; the Chief of Staff replies with the output as printed and says nothing about who is building what from anywhere else. It leads with what shipped since the last
  plan of an earlier day ("since yesterday", or "since <date>" when that plan is older): a count line,
  then one plain line per story or fix (`bug`, `security`) that moved, up to four ("And N more
  changes"), each marked from its `state-*` label as merged, live or checked on the customer's app,
  checked only on the done gate's own verdict: the file matches the recorded evidence head, and the
  latest counting row of every criterion on the deployed sha is a pass. The plan row records fix states
  too (`tracks`); against an older row no fix counts as shipped. Then, where the product map has the part, one line "You asked,
  not working yet" (The product map); on a full day it stands on the first line, and with one or two lines only its count does. The open problems follow: the resume
  time and stalls, a stopped area ("The import area is stopped until we fix why ..."), up to two blocking unknowns in
  the owner's words (assumptions and open technical spikes), what waits on the owner (open owner steps,
  and open questions whose scoped beads are not all closed: answered, withdrawn and stale questions are
  not counted), today's stories,
  pull requests and checks; no ids; at most `briefing_lines` (`--limit <n>` asks for fewer, and is the number of lines printed, the line on what is running included: one line is
  the first line with the offer and nothing on what is running; two are the first line, then what is running with the offer on the same line; three and more put the offer on a line of its own), the last words always "Ask for details on any item". The Chief of
  Staff sends it instead of its own summary. The sheet's wave lines count checked
  stories by the same rule.
- **Whose it is.** `plan.js today` refuses every role but the Chief of Staff. Nothing refuses a hand write to
  `.delivery/plans/`, or to the shared checkout; each role writes its own clone, a rule it keeps.
- **What rests on trust.** Plan rows are not chained (tamper-evident by git history, like warnings). The plan says what to do, not
  whether it was done: status still comes from beads, evidence and review records.
- **Not yet.** The Stop reminder when the day's plan is missing (R-02) and `team.json` `owners` with its
  validation (R-06). Stalls come first in the plan: see [The watchdog](#the-watchdog-stalls-and-the-wake).

### The watchdog: stalls and the wake

In the Vault nothing woke the team for four days after the weekly usage reset (the owner typed "Try
again" twice), a top-priority bead sat unclaimed 15.5 hours overnight, and a watcher polled 30 pull
requests every 90 seconds until GitHub's rate limit failed a deploy.

- **What can wake a stopped session (the probe, Claude Code 2.1.287).** Checked against `claude --help`
  and the Claude Code docs, with one `claude -p --model haiku` run in a scratch directory:
  - `claude --resume <session-id> -p "<prompt>"` continues that conversation non-interactively, under the
    same id, with its model, but not its permission mode: a session started in auto comes back in
    default (checked on claude 2.1.310, and seen on a real team as a woken builder stopped at approval
    prompts no one could answer), so every wake passes `--permission-mode`; run in the role directory, the role's
    `.claude/settings.local.json` (model, `DELIVERY_ROLE`, permission rules) and the role gate load
    (the scratch run fired SessionStart; `--resume` with an unknown id exits 1, "No conversation found",
    without calling the API). The resume of a real role session was not exercised live. A `-p` prompt is
    written to the transcript as an SDK prompt, not a typed one, so operator capture never takes it for
    the owner's words.
  - A session still open in another process cannot be resumed in place (documented as a conflict).
    `--fork-session` continues a copy under a new id. `claude agents --json` lists the open sessions with
    `status` busy, waiting or idle (its field names are read as the 2.1.287 output shows them).
  - A message from another session wakes an idle open session, but only from inside a session: a host
    job cannot send one, and a closed session has no inbox.
  - Hooks cannot wake anything later; `/loop` and
    `CronCreate` run only inside a live session and stop with it; cloud routines run on a fresh clone in
    the cloud and cannot reach a local session; during a usage limit their runs are rejected too.
  - A usage limit is written to the transcript as an assistant row with `error: "rate_limit"`,
    `apiError: "usage_limit_reached"` and `quotaLimits.resetsAt` (epoch seconds; milliseconds are read
    as such) and `rateLimitType` (`five_hour`, `seven_day`), text "You've hit your weekly limit · resets
    ...". The row is not documented: the reader fails open, line by line (a torn or empty line is
    skipped; an impossible reset time is "not known").
- **The stalls.** `watchdog.js check [--json]` reads beads, the goal sheet, the owner queue, the
  sessions of the roles on this host (see "Who runs now" above) and their transcripts, and reports, in plain lines.
  A role is not quiet while its turn runs, while a command it left in the background is within its time limit, or while it
  waits for a person's answer to a question box or a permission. Past `stall_hours` such a wait is said ("Waiting for an
  answer: <role> has waited 3.0 h for an answer in its session"); nobody is woken for it, since a wake answers nothing. The last line says when the automatic job last ran
  and what it did, or that it is not installed. The stalls:
  - idle: ready work and nothing in progress for more than `idle_minutes`, as above;
  - a bead in progress with no bead update and no activity of its holder's session for more than `stall_hours` (a goal field, 2 by default, owner-set like the others;
    `goal.js ask stall_hours <n>`), unless the holder is inside a `watch.js until` wait within the
    `--max` it declared; a verified or cut story wakes its holder to close it;
  - an item in progress with no update for three times `stall_hours` while its holder goes on writing ("No step recorded:
    <role> is active, and <item> has had no update for 7.0 h."): said here and in the pass below, and nobody is woken
    and no work is moved for it;
  - a story merged or deployed, waiting on its evidence rows, with no bead update for `stall_hours`:
    it goes to the Delivery Manager (deploy it, dispatch its reality check, record its evidence), never
    to its builder, who has nothing to continue;
  - a top-priority (P0) bead that can be taken now (in `bd ready`: open, not blocked, not an epic) and
    unclaimed for more than an hour;
  - work waiting on the Delivery Manager itself while its session has been quiet more than 10 minutes:
    a pull request whose review record (`.delivery/reviews/prs/`) shows a passing
    review waiting for the merge, a review asked for with no verdict, or a verdict (changes, red CI) to
    send back, or new commits pushed after it was sent back (its head on GitHub is no longer the one sent back:
    a review of the new head is due, and its builder is not woken) ("Waiting on the Delivery Manager: PR <n> ..."); never while it is working, inside its own
    `watch.js` wait, on its usage limit (the limit stall says when it resumes) or not on this host's
    roster. The key is the record's last row: the first wake for it goes at once, past the stall hour
    and both daily caps, so a stopped Delivery Manager is restarted within one cycle; the same row
    again is a stall like any other (an hour apart, then the doubling wait), and a new row is new work.
    Where its session could not be read, or itself waits for an answer, the line still says that the pull request waits, and nobody is woken for it.
    A record stops counting when every bead it names is closed, or the pull request is no longer open on GitHub
    (one request a pass, only while a review is in question; the same for a pull request sent back, and in the
    pass below). When GitHub cannot be read, the line says so and those pull requests are offered to nobody. `check` and
    the team status both print what could not be read. It
    never expires by age;
  - a deployed item with no story file and no criteria of its own: no reality check of it can be planned, so none
    is asked for, and the Product Manager is told to write its criteria, once a day while it lasts;
  - a session stopped on a usage limit: "The team resumes at <reset + 5 min> (restart scheduled)" once the
    job is installed, else "the team is stalled; the watchdog is not installed", and "Resume now" once it
    has reset (its held beads are not also reported as stalled);
  - a role whose transcript polls gh in a loop (gh and a sleep, with its s/m/h/d unit, inside one
    `while`, `until` or `for` that runs, not loop text quoted as an argument;
    `watch -n`, gh's own `--watch`/`--interval`) more often than every 4 minutes (R-25).
  Each is a warning in the ledger (`idle`, `stall`, `p0-unclaimed`, `usage-limit`, `tight-poll`), once per
  stall, in this host's own ledger file. A review record that cannot be read is a line of its own
  ("Unreadable: the review record of PR <n> ...; a stall waiting on it is not known"), and a pass with
  one never says "No stall: work is moving". A pass whose read of the beads fails or times out tries once
  more, waiting up to 30 seconds; when that fails too, `watchdog.js check` and the last-pass line say that
  the record could not be read and the team's state is unknown, never that nothing has stalled, and nobody
  is woken for work. The Chief of Staff who serves the team, in this project or another (`served_by`), is
  told once per outage: at the first failed pass at least 10 minutes after the outage's first, with no good
  pass between. It goes to that session's socket, else into the serving project's inbox, and the
  automatic job there wakes or starts that session with it even while its own record cannot be read (only a
  session on the roster is woken, and one on a usage limit not before its reset). An owner
  pause holds the message until it ends; `check` and `--dry-run` tell nobody. Nothing is paused or blocked. An owner pause that verifies silences all of it, the polling
  warnings included; an open andon (a failed check row) silences idle, quiet and P0 stalls for beads in
  its area only (they wait for its fix); a message telling the team to stop is not a pause. `plan.js
  today` lists stalls first ("0. Stalls first"), each routed to the session the watchdog wakes for it
  (sending it to another instance of the same role is a misroute, and it stays unrouted),
  and the resume time when a restart is scheduled; `plan.js brief` puts them first among the open
  problems, after what shipped, in plain words, then what the watchdog recovered by itself since the
  last plan (a day when none): "The plugin restarted stopped sessions on its own: the Delivery Manager
  once when a merge or review waited on it, and 1 other team member" (every wake for a stall, not
  for a message, a handoff or assigned work). When the watchdog could not read the record, the
  brief says so ("could not read part of the team's record") instead of showing no stall;
  `team-status.js` lists them under the idle line. Times are the host's local time with its zone.
- **Blocked work.** A bead whose latest note starts `Blocked:` (lifted by `Unblocked:`; either may
  have a date and author before it), or that an open owner-queue step names, is blocked. It gets no work wake in any state: it is
  not assigned, offered or counted as ready for the idle and P0 stalls, and is not reported as stalled or
  as waiting on evidence or review. A builder whose only assigned, unstarted bead is blocked is offered
  other work. A later dated note that does not start `Blocked:`, or a later line that starts `Unblocked:`,
  lifts a noted blocker; an ordinary undated line does not, and the watchdog's pass notes neither set nor
  lift one. `Blocked: none` (or no, nothing, no blockers, n/a, a dash; also `none so far` or `none, continuing`) is no blocker, and `Unblocked: no` lifts none. The prompts that ask a holder for a note say to start it with `Blocked:` while the blocker stands. A noted blocker older than `stall_hours` is reported to the Delivery Manager, at most once in
  24 hours while the `Blocked:` line says the same; changed words are a new report. A report asks for the owner's queue when
  the blocker names the owner or a step names the bead; a step with no blocker note is not reported.
  Messages, send-backs, handoffs and first starts wake as before, and so does the first wake for a new
  review record; a repeat for the same record is not sent while every bead it names is blocked.
- **The Delivery Manager's pass.** `watchdog.js pass [--record] [--json]` (lib/role-watch.js) runs in a
  role session and reads the team as a whole, in this order:
  1. what waits on the Delivery Manager itself: a handoff or message for it, a pull request whose review
     state (`waiting`, `stale`, `changes`, `failing`, `passed`, `ready`, `damaged`) is the manager's to
     move, a merged or deployed bead in progress;
  2. each role instance other than the manager holding a bead in progress: running (its last wake still
     runs, or its session was active in the last 10 minutes; never while stopped on a usage limit; an open
     session that is idle, one that waits for an answer and one that could not be read are named so),
     moving (a held bead updated within `stall_hours`, a turn that runs, activity in the last 10 minutes, or a wait: for
     `watch.js until` or for an answer; its work is not given to another builder), and wasted wakes
     (wakes in the last 24 h that named beads, none of which was updated after the wake). A held bead
     whose pull request waits on the manager, or that is merged or deployed, is not the holder's to move,
     and blocked work (above) is nobody's: the pass neither restarts its holder nor reassigns it, and offers no
     blocked item;
  3. what fails: not on the roster, a usage limit (with its resume time), a send-back newer than the
     holder's last move or activity, 3 or more wasted wakes, or work the holder can move unmoved for
     `stall_hours`; when nothing else fails, held work that waits on the manager quiet past `stall_hours`
     (the watchdog raises it as a quiet stall, so the pass names it as the manager's wait). Each failing instance gets one action, the first that applies: `report` a usage
     limit (or `reassign` its top-priority work when a builder holds nothing), `unblock` (the message
     that hands it the sent-back review), `note-block` (wasted wakes on, or quiet work in, what waits on
     the manager),
     `restart` (not running and not moving), `reassign` to a builder holding nothing, else `raise`.
     For the team: every free builder (a session of it open on this host, by its role directory or its
     team's session name in `claude agents --json`; holding nothing it can move: nothing in progress of its own
     that it can go on with, and no ready item assigned to it (work that is shipped, waits for its review or
     is on a noted blocker does not count, nor does an assigned item that waits on another bead or that a stop holds back);
     fewer open pull requests than `budget.open_prs_per_builder` (2 unless set); not stopped on the usage limit) is paired with a ready, unassigned builder item of its own (a story,
     a bug or a security bead, never another role's reality check, phase review, drift item or spike, never
     an epic or a shipped item, and only what the plan would offer: nothing whose
     criteria changed since it was made ready, with an unknown surface or no planned reality-check script,
     no child naming a criterion its story lacks; in a stopped area
     only its linked fixes, nothing resting on an external-host assumption not yet observed, no later wave
     that would leave the current one half-built, no start the owner-set budget cannot finish, no new area
     near the limit), highest priority first, P0 or not (`assign`, all pairs in one pass). The pairs of one
     pass are budgeted against each other, each
     counts as started for the next, so a pass gives out no more than could all start. A builder
     named as a reassign target is taken out of the free ones first, so no builder is told two items; when
     the session list cannot be read no builder is called free, and the pass says so; when what the plan holds
     cannot be read nothing is offered and the pass says why, and an item it cannot read is named
     and left out; with none free,
     every builder failing, or holding only blocked work that has not moved for `stall_hours`, and top-priority work
     the plan would offer ready, `add-builder` names `team-role.js add builder --count
     <n+1>` for Staffing to run. Where Staffing is retired, or the team has none, no role session may change the
     roster: the line says so, and gives the commands to run from a shell outside every role session (a retired
     builder whose folder is still prepared is brought back first, else one is added) and what the Chief of Staff,
     or the one that serves the project, runs after them. A builder whose only failure is work waiting on the manager is not
     stuck (that wait is the manager's), so it never adds a builder. At `budget.builders_cap`, where the
     roster command refuses, `raise-cap` asks the Chief of Staff instead, for the owner to raise the cap;
     the cap of a product that another project serves cannot be raised from there, and the line says what can be done.
     A retired holder's work is always released or reassigned, whatever else is true of it. The manager, Staffing and the Chief of Staff are named by their instances in team.json.
  `--record` appends the pass to `passes.ndjson` in the watchdog's directory and writes the action and
  its reason as a note on every bead the failing instance holds, once per change of action (a count in
  a reason may grow without a new note). It also carries out the team's action, once per change:
  `assign` sets each paired bead's assignee to its builder (in the recording `BEADS_ACTOR`'s form) and
  queues each builder a message; `add-builder` queues Staffing the roster command (only Staffing runs
  `team-role.js`; with Staffing retired, the Chief of Staff gets the shell commands for the owner's queue) and notes the bead, and the pass after the new builder is on the team assigns it;
  `raise-cap` queues the Chief of Staff one message and notes the bead. "Once per change" is against the
  last pass that carried a team action, so a pass with none in between does not queue it again.
  Data that cannot be read is one line saying so: no pass row, no note, never a healthy team. Any
  role runs `pass`; `pass --record` assigns beads, and it is the
  manager's alone: no other role runs it, and
  `watchdog.js` refuses it in a role session of another instance.
- **The wake.** `watchdog.js wake [--dry-run]` wakes, for each due stall, its session: the holder of a
  stalled bead or of a bead stopped by the usage limit, else the Delivery Manager. One run carries every
  line for that session in one prompt. The command, in the session's role directory with
  `DELIVERY_ROLE`, `DELIVERY_WAKE` and `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0` set (a headless run
  otherwise stops the background subagents its turn started, such as the Delivery Manager's reviewer,
  ten minutes after the turn ends; the wake's own limit still bounds it), always with
  `--permission-mode <mode>` first (team.json
  `permission_mode`, which start.js records; for a team recorded before it, the mode the session
  started in; auto when neither says; nothing for `default`; an unreadable team.json or an invalid mode
  is no wake, alarm only): `claude --resume <id> -p "<prompt>"` when the role has no live session;
  `claude -c -p` when the roster has no session id; nothing when open sessions cannot be listed
  (`claude agents --json` failed: alarm only), or when its role directory is not on this host. One
  live session per role (`lib/one-session.js`): a session is the role's when it runs in its role
  directory or inside it (a builder's worktree) or under its own name `<instance>@<team>`, whatever
  id the roster has. A role with a live session is never given a second one. A busy one is left to
  work; an idle one is handed the wake as a message on its own socket
  (`<runtime dir>/cc-socks/<pid>.sock`, `lib/session-message.js`), sent under the host job's name,
  `Watchdog (a host job, not the owner)`. A message kept for a role
  is kept whole in its inbox file, `watchdog/inbox/<role>.ndjson` among the project's records
  (`lib/inbox.js`), up to 65536 UTF-16 code units, with its real length past that (the sender is told
  only part was kept), and reaches the role whole in its wake up to 4000 code units; a longer one, a
  send-back note and a holder's blocker note past that length end `[shortened: N of M characters; ...]`,
  counted on the stored text and never splitting a character, naming the line of that file, or the bead,
  that holds the full text, and with more than five held the wake names the lines of the earlier ones.
  One wake holds at most 96 KiB of these (a start takes no argument past 128 KiB): messages, handoffs and send-backs
  first, then blocker reports. The rest is named in the wake by its file or bead, stays undelivered, and comes with a
  later wake. A message marked quiet is news nobody has to act on now: it starts no wake and no team, and goes with the
  role's next wake.
  The hand-over is logged as a wake (mode `message`), so the
  caps and the doubling hold; when the socket does not take it, the line says so and nothing is
  started. The frame format is Claude Code's own and undocumented (read on 2.1.318), and a session in
  another permission mode may hold a peer message for its user's approval, so a hand-over is not proof
  the turn ran: the stall checks still read whether the bead moves. A session not open whose last turn carried more
  than `wake_fresh_above_tokens` (team.json, 120000 by default, 0 for never; read from the usage its
  transcript records) is woken in a fresh session in its role directory instead (`claude -p`, no
  resume), told that its earlier conversation is not loaded and to start from its in-progress beads:
  a resume reloads the whole conversation, and one day of wakes took a real Delivery Manager's turns to
  236k tokens. The fresh session is named like every role session, `<instance>@<team>` (`--name`), and the next wake resumes it (a
  fresh role session starts near 53k tokens). The check for unrecorded operator input (`operator.js pending`) is
  per session, so a fresh Chief of Staff is told to run `operator.js pending` first.
- **Where a role session compacts.** A role's rules are loaded when its conversation starts and given again only when it is
  compacted. So every role session the plugin starts (a launch, a wake, a revive or restart, a role's unit) gets
  `CLAUDE_CODE_AUTO_COMPACT_WINDOW` from `compact_at_tokens` (team.json, 220000 by default, 180000 or more; 0 starts it
  without the variable, an inherited one too, so Claude Code's own setting holds) and compacts in place: the same session, and the owner's link to it, stay. Claude Code compacts about 33k
  tokens below the window (220000 fires near 187k), and a Chief of Staff holds 88k to 95k right after a compaction, so
  a smaller window would compact again and again: hence the minimum. The variable goes before a user's
  `autoCompactWindow`, `/autocompact` and `--autocompact`, and a value in a settings file's `env` wins over it; one in
  the environment of whoever starts the session is replaced. It is read at a start, so a running session takes it at
  its next one. No settings file is written for it.
- **After a plugin install.** Each installed version lives in its own directory, so a conversation that ran an older version
  remembers paths that are old or deleted. The roster keeps the plugin version each session started or
  resumed under (`plugin_version`, written by `team-join.js register`; for a session started before
  that, the last plugin path its own commands named). A session not open whose last version is older
  than the one the watchdog runs (the installed one) is woken fresh instead of resumed, told which
  version it ran and which is installed. A running wake is never stopped, and an open idle session is
  handed the wake as a message, as above, never forked or started fresh beside it. The host manager is
  the exception: its session belongs to its unit, so while its recorded version trails the installed
  plugin it gets no wake of any kind, open or not (`Not woken: ... the host manager is moved onto it
  only by a restart of its unit delivery-host-manager.service (when idle), never woken in place`), and
  the start pass's stale-session restart moves it through that unit. A host manager on the installed
  plugin gets its wake as a message, as every role does. Nothing tells a conversation resumed any other way that the plugin moved
  and where its scripts are now; and a script path from another installed version of
  this plugin is to be run at the current plugin root (delivery-plugin-planning-8wz).
- **Assigned work runs.** A role holding assigned or claimed work it can start (in progress, or open and ready) whose session has been quiet more than 10 minutes is woken to work it, message or not, never a busy, usage-limited or epic case. A wake for assigned work alone comes at least five minutes after the role's last wake, waits twice as long after each wake that carried the same bead (5, 10, 20 ... minutes); once its holder took a turn after such a wake it was told, and the next is 2 hours later, then 4, and has a day of its own: 12 such wakes (24 for the Delivery Manager), which never count toward the 48 that messages and handoffs have. Work its holder cannot move is not woken: a bead whose pull request waits for its review (any review state but changes asked or sent back), and an open bead queued behind another bead its holder has in progress and can go on with (one that is shipped, waits for its review or is blocked queues nothing). Past `stall_hours` a bead waiting for its review is the Delivery Manager's stall, not its builder's. Work an open owner-queue step names waits for the owner and is not woken. While main is red or its area is stopped, open work is woken only when the role gate would let its holder claim it (a repair); work already in progress is still woken. Past `stall_hours` the in-progress stall wakes it instead. Assigned wakes do not count toward the stall wakes' hourly gate, daily cap or per-stall backoff, and a stall wake that goes out carries the holder's assigned work with it (hjx.1).
- **Every wake gives the first turn.** A wake prompt names what woke the role, then gives the same
  first turn a session start gives (`scripts/lib/first-turn.js`): read your in-progress beads, then
  `bd ready`, then your messages; continue what you hold; holding nothing, take the next ready item or
  add a note that starts `Blocked:` (a later note that starts `Unblocked:` lifts it). A wake never names only its one stall (hjx.1.6.12).
- **An idle builder takes the next ready item.** The idle stall above fires only when nothing at all is
  in progress. Each pass also finds every builder that holds nothing it can move (work waiting on its
  evidence rows, on its review or on a noted blocker does not count; a pull request with changes asked or sent
  back does) and has fewer open pull requests than `budget.open_prs_per_builder` (2 unless set) and whose session has been quiet more than 10 minutes, while a story,
  bug or security bead is ready, unassigned and claimable, and wakes it to claim that item, a
  different one for each idle builder. Fix work is offered first: a fix linked to a failed check or a
  stop (`metadata.fixes`, or the stop's recovery work), then security, then other bugs, then stories,
  each in `bd ready` order. In a stopped area only repairs are offered. The wake is paced
  like assigned work (five minutes apart, the assigned day and backoff), spends none of the stall
  wakes' hourly gate or daily cap, and is also recorded as an `idle-role` warning, so idle with ready
  work is never a quiet state (hjx.1.6.12). A session the team revive started, or restarted onto the
  installed plugin, that has had no turn since is woken once with the first turn: a handover, which goes at
  once (not five minutes apart) and also spends none of the stall budget.
- **Handoffs.** `merge-gate.js merged` hands the deploy of each story it marked merged to the watchdog,
  and `evidence.js state <bead> deployed` hands the reality check (`.delivery/watchdog/handoffs.ndjson`,
  `lib/handoff.js`): if the Delivery Manager's turn ends there, the watchdog wakes it for that step with
  the exact commands at once (below), not after the two-hour evidence stall. Each handoff wakes once; a
  step the record already shows taken (the bead deployed, the `<bead>-rc-<sha>` child created, the story
  verified, cut or closed) is closed at the pass with no wake, and the row keeps what showed it
  (`done_why`); a deploy counts only when recorded after the merge (`merged_at`, a gate field only
  the Delivery Manager's scripts write). Like a message, a handoff is a handover, not a warning in the ledger. A handoff
  in an area stopped on a failed check wakes for repairs and for work in progress, as the role gate
  has it; other work there waits for the stop.
  The promise, a merged story at its reality check within one watchdog interval with no loop kept by
  hand, holds where the watchdog's host job runs (launchd, systemd or cron). A host with none cannot
  keep it, and `watchdog.js install` refuses there with the way out.
- **Wake at once.** A message kept for a role that is not running, a handoff, and a wake that ends each
  drop a kick in the watchdog's `kicks` directory (`lib/kick.js`). The systemd job watches it with a
  path unit (`DirectoryNotEmpty`), the launchd job with `QueueDirectories`, so a run starts as soon as a
  kick waits: a handoff or a message to an idle role starts its turn within a minute, not at the next
  timer pass. The run takes the kicks before it reads the record (its log says `Kicked: <n>`), takes
  another pass under its lock for kicks that land meanwhile, and a kicked run waits up to a minute for
  another run's lock. A new message or handoff waits only for a wake of its role that is still running
  (whose end kicks the next run); the five-minute gap holds assigned work alone, and no daily cap holds
  a handoff or a send-back (a message stops at 48 wakes a day, not counting wakes for assigned work
  alone). A pull request whose checks failed wakes its author the same way (below). A pull request sent back to its author (`review.js send-back`) wakes the author once, as a
  handoff, while the send-back is its last review record. A session open and busy in a terminal is not woken;
  its handover waits for the next pass. A systemd job installed earlier gets its path unit from its own
  next run; a launchd job gets `QueueDirectories` when reinstalled. cron cannot watch a directory, so
  there a kick waits for the next pass, as `install` says.
- **A red pull request is its author's first work.** Each pass asks GitHub once (`gh pr list`, 8 seconds at most,
  `lib/red-prs.js`) for the product's newest 200 open pull requests and their checks. The checks of the newest head are
  counted as the merge gate counts them, every run of them; red means that one ended as failed. The author is woken once
  per head, with the pull request, the failed checks and what to do: read the log, reproduce, fix, run `check.js`, push
  once. The wake is a handover: it goes at once, never into a turn that is running, and counts in the day's 48; the owner's
  pause holds it. Until the newest head is green or the pull request is closed, it stands first in every other wake of
  theirs, the role gate refuses their new claims (under *Claim*), and neither the watchdog nor the Delivery Manager's pass
  offers them new work. All three ask one rule, so what the gate lets such an author claim is still offered to them: a
  repair (one that fixes a red main, say), or a bead a red pull request names. The Delivery Manager's pass gives a repair to a
  free builder with no red pull request first. **One held for the owner's approval is red on purpose** ("## Held
  regressions" of its story): from its passing review on, the checks that had failed by then hold nobody and wake nobody.
  A check that fails after that review, a
  rerun of the held one too, counts as ever and is told anew. Every failed check counts before that review, once the owner has
  approved (its tests are then updated), and where the review record or the story cannot be read; the Delivery Manager can
  free the author then, as below. A check that ended without a result (cancelled, out of date, waiting for a person) holds nobody:
  the author is told once to run it again. The author is whoever holds the bead the pull request names (`Refs <bead>`);
  when nobody holds it, the role of the `team/<instance>` branch. To free an author, the Delivery Manager assigns that bead
  to another role or takes it over, or the pull request is closed. One held by the Delivery Manager, or by a name that is
  not on the roster, goes to the Delivery Manager and holds nobody; one from a fork is left out. An author with no session
  on this host is named in the pass and not woken from here. Names of checks and branches stand in quotes, shortened, as
  names from GitHub; only beads of the tracker are named. Where GitHub gives no answer in time, which a repository with
  very many open pull requests and checks may come to, or answers only through REST, nobody is woken or held for one, and
  the pass says so.
- **The wake's limits.** At most one wake per session an hour whatever the stalls; at most 6 a day per
  session, 24 for the Delivery Manager (`delivery-lead`), which assigns, reviews and merges for every
  other role (its handovers likewise go up to 96 a day, against 48 for other roles); each stall waits
  1, 2, 4, 8 ... hours after each wake that carried it; never while that session's last wake still runs, however long ago it started (each wake runs in its own process group
  under `lib/wake-run.js`, which stops the whole group after 2 hours, SIGTERM then SIGKILL, and lives
  until the group is gone; the guard checks that the logged pid is alive and is still that supervisor, reading its command and start time from /proc where there is one: a pid that runs another program, or started more than a minute after its wake row, is not that wake, and a pid whose command and start cannot be read counts only within the 2-hour wake timeout plus the 30-second kill grace of its row; the wake plan and the Delivery Manager's pass both ask this about a wake pid with its own row's time before they hold anything. The supervisor and
  its session run in a systemd user scope of their own, `delivery-role-<instance>-<ms>.scope` with
  `TasksMax=1000` and `MemoryMax=3G`, wherever the user's systemd manager can be reached
  (`lib/role-scope.js`), as `team-revive.js` starts and `start.js --launch` do: started straight from the
  host job, a woken session ran in the watchdog service's cgroup and shared its task limit. Every such start
  is made by a small program that ends at once (`lib/start-apart.js`), so the new session is the service
  manager's from its first command and never the child of the session that started it, which waits a minute
  to see it up: its role commands are taken as its own role's at once. A session run inside another role's
  session is refused as before; that refusal says that it may pass when the session was only just started. Elsewhere it
  is a plain detached child. When systemd-run refuses the scope (it does so at once, before the session
  runs), the session is started once as a plain child, and only while the role still has no live
  session in a fresh list; otherwise nothing starts, no wake is logged and its messages stay waiting
  (`start.js --launch` says "not started"). No plain child is started from inside a role session's unit
  (`delivery-role-...`, `delivery-host-manager.service`: the Chief of Staff's or the host manager's own session
  starting another role, or a session Claude Code's background service hosts there), with systemd-run refusing
  the scope or not found (0.65.24): the child would stay in that unit's cgroup, where every command of the new
  session that needs its role is refused as run in another role's unit. The role stays missing, the line and a
  `held` row (`held: role-unit`) say why, and a pass run outside every role session's unit (the watchdog's host
  job, a terminal) starts it. The host manager's own unit is its own cgroup already; a unit written by
  hand outside the plugin, such as a Chief of Staff's Remote Control service, is the one start path the
  plugin cannot reach); never before the session's own usage limit resets (then once,
  for everything due). Past a limit the stall stays an alarm: "Alarm only: <session>: <reason>". A usage
  limit with no known reset keeps one key and one warning however often a wake is rejected again. A
  usage-limit wake starts within the 5-minute grace plus one job interval of the reset (at most 20 minutes at
  the default `--every 15m`; `--every 5m` keeps it within 10). `run`
  takes a lock (`.delivery/watchdog/run.lock`), so concurrent runs wake once.
- **Forks.** A fork's `team-join.js register` (with `DELIVERY_WAKE=fork`) is recorded in the roster entry's
  `forks` list, never in place of the owner's open session, which stays the one the watchdog reads;
  operator capture leaves the roster alone for a fork, and a fork keeps its own session id and
  transcript locator (`.delivery-session.fork-<wake id>`), so `operator.js` records, syncs and acks as the
  fork, never as the owner's session. The forks' transcripts count with the primary's
  for activity and the usage limit, so a fork on the limit holds the next wake until its reset. Forks
  older than a day drop off the list; their transcripts stay on disk.
- **The log.** Every wake, skip (at most one an hour per session) and scheduled wake is a row in
  `.delivery/watchdog/wakes.ndjson`, rotated to `wakes.ndjson.1` past 1 MB; each wake's output goes to
  `.delivery/watchdog/logs/` (the newest 50 kept); the job's own output to `job.log` (rotated past 1 MB).
  All of `.delivery/watchdog/` is gitignored: it is this host's. Each wake is one turn of that session;
  the next run checks again. `DELIVERY_CLAUDE_BIN` names another `claude`.
- **A wake that outlives its limit is stopped.** A wake still running past the wake timeout plus the kill grace outlived its supervisor's own stop: before it wakes anyone, the pass ends it (SIGTERM to its session's process group and to its supervisor, which stops the whole group as at the limit), logs a `wake-stopped` row with what it signalled, and counts it as ended, so its role can be woken again in that pass. A later pass, once the kill grace has passed and within an hour of the stop, sends SIGKILL to any signalled target that is still that wake's (the supervisor while it reads as that wake by its row's time, a group while its leader started before the stop), once, as a `wake-killed` row; a number reused since, or an old row after a host restart, is never killed. A wake whose row cannot be written after its spawn is stopped at once, so no run goes untracked.
- **The host job installs releases in one way only,** for every team of the host at once: the automatic upgrade (`upgrade-teams.js`, below). No team's job installs for its own folders.
- **The host job: once per host, installed by the Chief of Staff (or the host manager) or from a shell.** `watchdog.js install [--every 15m]` prints
  what it would write and how to remove it; `--apply` writes it; `watchdog.js uninstall` removes it in
  every form (running it again says "Nothing to remove"). The owner has no terminal, so the Chief of Staff and the
  host manager run `install` and `uninstall` from their own sessions (their allow rules cover it), for their own
  project and, with `--project <root>`, for a product that both (1) has a committed team.json (read from git HEAD, never the working file) naming their project in `served_by` on its chief-of-staff role and
  (2) is a product the host knows: on the host manager's team list, or with a prepared team folder whose role markers name it (a repository that only claims to be served is refused)
  (the host manager: any team on the host's list). The script refuses every other role and every other project; `session-address.js --project` follows the same rule, `upgrade-teams.js` reads "outside any role session" the same way, and `host-manager.js restart`/`tick`/`run-session`, `team-revive.js start` and `watchdog.js pass --record` judge the role of the session that runs them. With no role session above, the role the command's own variables and directory name (`DELIVERY_ROLE_ID=host-manager node host-manager.js restart`) is judged only where "outside any session" is established (a shell, the host job, a plain session: point 4), where naming a role can only get the command refused; where it is not established (point 7) nothing the command says is read, and these are refused whatever its variables. Since 0.65.24 these scripts decide by the role of the session too: `lib/gate-context.js whoAmI` (the writers that use it: `goal.js`, `owner-queue.js`, `evidence.js`, `ready.js`, `merge-gate.js`, `review.js`, `a3.js`, `andon.js`, `assumptions.js`, `warnings.js`, `wave.js`, `plan.js`, `plan-sync.js`, `reality-check.js`, `verify-run.js`, `surface.js`, `watch.js`, `versions.js`), `operator.js`, `outage-drill.js`, `team-join.js`, `review-run.js`, `prepare-role.js`, `plugin-local.js`, `upgrade-teams.js` and `start.js` (`--migrate --apply`, `--owner-record`). Not every script that writes has such a check: `team-role.js` and `materialise.js` have none (whose they are is a rule each role keeps), and `start.js --launch` starts the team's sessions with no caller check of its own (the folders it prepares, the unit `--keep-alive` installs and the host job it installs are each checked by the script that writes them: `prepare-role.js`, `host-manager.js install-role`, `watchdog.js install --apply`). A role session above is that role whatever the command's directory and variables say; a plain session or none is outside any role session, as before; a command that names a role (a role variable, or a role marker in or above its directory) where the session above cannot be read, or is not clear, is refused with the reason. The role variables of a command can only take a role away: `DELIVERY_ROLE_DROPPED=1` (set by `verify-run.js` on the steps it runs) makes a role session's command refused where a role is needed. That variable is a convenience for a caller that means to drop its role, not a protection: the step it is set on can unset it. The hooks read the role from their own process's environment, which the session that runs them set; the session id a script reads from `CLAUDE_CODE_SESSION_ID` (`team-join.js`, `operator.js`'s own transcript) is still the command's to set.
  Nothing installs it by itself. `wake` and `run` are refused to every role session, and `install` and
  `uninstall` to every role but those two. Only `check` (and `pass` without `--record`) runs in any role session.
  - **Which session runs the command** is read by the script from the processes above it
    (`scripts/lib/session-identity.js`), never from the command's own environment or working directory, which the
    caller sets (`cd <another role's folder>`, `DELIVERY_ROLE_DIR= ...`, `DELIVERY_ROLE=host-manager ...`). The
    script walks its parent processes up to the machine's first process (Linux: `/proc/<pid>/stat`, `exe`,
    `cmdline`, `cwd`, `environ`, `cgroup`; macOS: `ps -A -o pid=,ppid=,comm=`, `ps -o args= -p <pid>` and
    `lsof -a -d cwd -p <pid> -Fn`). On Linux a file is read only when it is on the kernel's own proc filesystem
    (`statfs`), a process's `stat` must give that process's own number, the command's own entry is the one
    `/proc/self` gives and must carry the number the command runs as, and process 1 is the machine's first
    process only when the command is in the machine's first process namespace (`/proc/<pid>/ns/pid` is
    `pid:[4026531836]`): the name of process 1 is not read, because a command can run any program as process 1
    of a namespace of its own. A process is Claude Code when its program file is `claude` or
    `.../claude/versions/<version>`, or it is node or bun (a file named with its version too: `node-22`) that the
    kernel names `claude` (the title a node install gives itself) or that runs `claude-code/.../cli.js`; a first
    argument of `claude` alone is not enough (`exec -a claude node x.js` is node to the kernel), and neither is
    the name of a link node was started through, which the kernel shows only on a node that does not name its
    own main thread (node 24 does). Claude Code's background service (`claude daemon run`) and
    the process that holds a session's terminal for it (`claude bg-pty-host`) are not sessions and say nothing; a
    session under them is *hosted*. Then:
    1. A Claude Code process above the command whose working directory is in a role folder (a `.delivery-role.json`
       in or above it): that marker is the role, whatever the command's environment and directory say. Nothing
       else gives a role. The role variables in a session process's own environment do not (0.65.24): in 0.65.22
       and 0.65.23 a session in no role folder acted for the folder its `DELIVERY_ROLE_DIR` named, and the
       background service keeps the environment of the session that first started it and hands it to every
       session it hosts, in any folder, so each of those acted as the role that happened to start the service. A
       hosted session in no role folder is now a plain session; a hosted session started in a role folder is that
       folder's role, and its records carry the folder's marker's actor. A session nothing hosts, in no role
       folder, started with a role's variables and with no session in a role folder above it, is refused. What
       this ends: a background session a role starts (`claude --bg`) in a folder that is not its role folder no
       longer acts as that role.
    2. Every Claude Code process above the command that is for a role folder must be for the same one. A session
       started inside another (a `claude`, or a program that passes for it, run from a role session in another
       role's folder) is refused: the role is not clear.
    3. The marker must be its folder's own: its instance is in its project's team.json and not retired, a `role`
       it names is that instance's, the folder is named for the instance, and it is where the project keeps it:
       `<project>-team/<instance>` beside the project, the folder `prepare-role.js --team-dir` recorded in the
       roster when it made it (`role_dirs`: without it a team prepared with `--team-dir` could never
       register), or the `role_dir` the session registered from. The role must also be the one the committed
       team.json gives the instance (0.65.24): the manifest at git `HEAD` is read, with a git taken from
       the places a system keeps it (`/usr/bin/git` and the like) or the session process's own `PATH`, never the
       command's, with none of the command's git variables and with replace refs off (`GIT_NO_REPLACE_OBJECTS=1`:
       `git replace` put an edited file in the committed one's place with no commit). A working team.json that
       gives the instance another role than the committed one, or lists an instance the committed one does not,
       is refused. So is a read that fails where a repository is: a broken repository or configuration, a git
       that does not answer in 10 seconds, and a `HEAD` that names no commit while the repository has any ref
       (`git checkout --orphan`). One failed read is passed: git's own refusal of a repository another account
       owns (`fatal: detected dubious ownership`, as the first line git prints; the same words elsewhere in its
       output, which a path in a broken include can put there, are a failed read). When the first git cannot
       read the repository, the next ones of those places are asked before the read counts as failed, and only
       those that are the administrator's own (the file and every directory above it belong to root and no other
       account can write them): a program called `git` in a directory of the session's `PATH` that its account
       can write is never asked after a read the session broke. So a newer git the session's own account
       installed is not asked either, and a repository that only such a git reads still refuses the project's
       role sessions. Not refused, because nothing is committed to compare with: a project that is not a git
       repository, a repository with no commit and no ref, and one that has never committed its team.json
       (`team-role.js` and `start.js` commit the manifest when they write it). That is a first setup, and it is
       also what a session with a shell can make of a committed project (it moves `.git` aside, or deletes every
       ref): the committed manifest is a record against a quiet edit, not a lock. Inside a
       unit the plugin wrote for a role session (`delivery-role-<instance>-<hash>.service`,
       `delivery-role-<instance>-<ms>.scope`, `delivery-host-manager.service`), the unit's name and the
       `DELIVERY_ROLE` the unit started the process with must be that instance; a command in such a unit with no
       session above it (started detached) is refused, except `host-manager.js run-session` as the unit's own
       start (0.65.23): the unit is the one of the instance it is asked to run (its role read from the project's
       team.json, so a host manager instance named for its machine starts too, 0.65.24), and the unit's main
       process, as the service manager gives it (`systemctl show`, from a fixed place, with none of the command's
       variables, 5 seconds at most), is that command or above it (the project's launcher starts the script as
       its child). A command started detached has left the main process and is refused. Where the service manager
       cannot be asked (no `systemctl`, an error, no answer in time) or names no main process yet, the topmost
       process above the command must be held by the service manager, be in that unit, and carry the mark systemd
       leaves on what it starts (`SYSTEMD_EXEC_PID` equal to its own number), as in point 6. Before, one such
       call that failed, was slow or answered 0 refused the unit's own start, and the unit restarted without end.
       A command left behind in the unit can give itself that mark, so where the service manager cannot be asked,
       or names no main process (between restarts), it passes for the unit's start, whoever left it there. All it
       can start by that is the instance of the unit it is in, which that role's session may start anyway. A hosted session is not compared with the unit or the variables: both
       are the background service's.
    4. A Claude Code process above that is for no role folder: a plain session, treated as a shell outside any
       role session, with one exception: a session hosted by a background service that runs inside a role
       session's unit (the service was started from that role session, and starts a session for whoever asks it,
       that role session included). Reads run there as from outside; what only a run from outside may write is
       refused (point 7). No Claude Code process above, read up to the machine's first process: outside any
       session, when the command also shows where it came from (point 6). In both cases the command's own
       `DELIVERY_ROLE`, `DELIVERY_ROLE_ID`, `DELIVERY_ROLE_DIR` and a role marker in or above its directory are
       still read, and can only refuse (they are judged as before); they never grant: a command that names the
       host manager or the Chief of Staff is let through only where the same command naming no role is. In the
       hosted session excepted above, and in the sandbox of point 7, a write is refused whatever they say. That
       was not so before the second review of 0.65.24: there `host-manager.js restart`, `tick` and `run-session`,
       `team-revive.js start` and `watchdog.js pass --record` took the role from the command's variables, and
       every session the background service hosts carries the variables of the role session that first started
       the service. More than 64 processes above a command is refused, never read as "none above" (0.65.24).
    5. Where the processes cannot be read to the machine's first process (a sandbox or container with a process
       namespace of its own; a `/proc` that is missing or is not the kernel's; `ps` failing; Windows) and the
       command names a role (one of those variables set, or a role marker in or above its directory), the command
       is refused with the reason and what works: run it as a command of the role session itself outside any
       sandbox, or from a shell outside every role folder with no `DELIVERY_ROLE` variable set. With nothing
       naming a role, a read runs as from outside and says that the processes could not be read. On macOS a
       process's environment is not read, so point 3's `DELIVERY_ROLE` comparison is not made there, the
       namespace checks and point 6 do not exist there (process 1 is known by its name, `launchd`), and the reader
       is built to the documented output of `ps` and `lsof` and tested on canned output only.
    6. A command left behind by what started it (0.65.24; Linux with systemd). `( cmd & )`, `nohup cmd &`, `disown`
       and `setsid cmd` leave a command running with the service manager as its parent and no session above it;
       it read as a run from outside any session. "None above" is now taken only when the topmost process above
       the command shows where it came from: the command has a controlling terminal; or that process runs as
       another account (sshd, cron, a login); or the service manager started it for a unit, which it is asked
       (`systemctl show`, from a fixed place, with none of the command's variables) and must name that process as
       the unit's main or control process (the watchdog's job, a timer's service, `systemd-run --user --wait
       --pipe ...`). `SYSTEMD_EXEC_PID` in the process's environment is not taken for that, because a command can
       set it, except where the service manager cannot be asked at all. With none of these, the command is refused
       when any Claude Code process runs on the machine, and read as from outside when none does (a CI machine).
       A command whose shell session still runs under a Claude Code process that is not above it is refused too.
    7. Where "outside any session" is not established, what only a run from outside may write is not written
       (0.65.24: before, only `watchdog.js install --apply`, `uninstall` and `upgrade-teams.js` refused, and only
       inside a user namespace). Two cases. A user namespace is a sandbox any session can make around a command
       (`bwrap`, `unshare`), and inside one a command can hide the processes above it, or lay other processes'
       entries over them; the command is in one unless `/proc/<pid>/ns/user` is `user:[4026531837]` and
       `/proc/<pid>/uid_map` maps every id, and inside one "no role session is above" is never concluded. And the
       hosted session of point 4. In both these are refused, whatever the command's variables and directory
       name: `watchdog.js install --apply` and `uninstall`; `watchdog.js pass --record`; `upgrade-teams.js` (other
       than `--dry-run`); `prepare-role.js`; `plugin-local.js`; `host-manager.js install`, `install-role`,
       `install-front-door`, `restart`, `tick` and `run-session`; `team-revive.js start`; `start.js --migrate
       --apply` and `--launcher --force`, and the role folders a plain `start.js` prepares. Reads, dry runs and
       what needs a role anyway run as before. Not refused there: `watchdog.js run` and `wake`. What a pass does
       is decided by the plugin from the project's record, not by its caller, and the suite's own tests of the
       host job run it as a real child inside the suite's sandbox, where it cannot be told from a role session's
       command in a sandbox of its own; a role session that wraps `watchdog.js run` in a sandbox and blanks its
       variables still gets a pass run, and an automatic upgrade that pass starts is then refused inside
       (`plugin-local.js`, `prepare-role.js`) and recorded as a failed attempt.
       **Known gap: a container that is itself a user namespace** (rootless podman or docker, Gitpod, unprivileged
       LXC) reads as such a sandbox with no session anywhere, so there everything in the list above is refused
       from a shell, from a plain session and from the host job alike, where before 0.65.24 only `watchdog.js
       install --apply`, `uninstall` and `upgrade-teams.js` were. The refusal says so. The way round is the role
       session that may run the command, which is read as its role there too: from the Chief of Staff's own
       session, `watchdog.js install --apply`, `upgrade-teams.js` for its project and `team-revive.js start`. Two
       things have no way round there yet: a first setup (`start.js` prepares the role folders before any role
       session exists, and is refused), and the host job's automatic upgrade (each attempt is refused inside and
       recorded as failed; the Chief of Staff runs `upgrade-teams.js` instead). A
       process namespace made by the machine's administrator (a container in the machine's own user namespace) is
       not such a sandbox: with nothing naming a role a command installs there as a shell does. The test suite
       runs inside one (`scripts/testing/run-tests.js`), in a cgroup namespace of its own so that a role session's
       unit above it is not read as the tests' own; its tests give the processes above a command in code
       (`scripts/testing/fake-procs.js`), never by a variable.
  - **The variables the job is written with** are the session's, not the command's. In a role session
    `CLAUDE_CONFIG_DIR`, `XDG_CONFIG_HOME`, `XDG_STATE_HOME`, `HOME` and `DELIVERY_HOST` are taken from the
    session process's own environment where it can be read (Linux), else from the `env` block `prepare-role.js`
    wrote in the role folder's `.claude/settings.local.json`, else left unset (`HOME`: the account's own home
    directory); `PATH` is the session's entries followed by the settings'. A value on the command that differs is
    printed as a `Note:` line and not used; the host's team list is the one the session's `XDG_CONFIG_HOME` names.
    From a shell outside any role session the installing shell's own variables are used, as before.
  - **What is enforced live, and by what.** (1) The script's own check above, every time it runs, in whatever
    form the command line took: it does not read the command line. (2) The native permission settings
    `prepare-role.js` writes in each role folder: the allow rules for the lane's own commands (`watchdog-install`
    for the Chief of Staff and the host manager) and the deny rules, with the session's permission mode. Nothing
    else judges the command line. The script's check is one against mistakes and the cheap ways round a refusal, not a boundary
    between processes of one account. What it does not stop: a role session that can run any command as the
    owner's user can write the same files itself, load code into node (`NODE_OPTIONS`), run a changed copy of the
    script, have the service manager start a process for it (`systemd-run --user`, a unit file, a timer: it is
    then a unit's main process like any other) or hand one to cron or at, give a command a terminal (`script`,
    tmux), start a new Claude Code session in another role's folder (it is that role's session, whoever started
    it; through the background service it is not even a descendant of its starter), run a program that passes
    for Claude Code (a copy of any program saved as `claude`, node with the title `claude`), move its process to
    another cgroup of the account, or commit a change to team.json (the committed manifest is a record in the
    project's history, not a lock). The permission settings
    `prepare-role.js` writes deny every role, the `any` lane included, the one-line forms of the commands that
    start a process outside the session or inside a sandbox (`systemd-run`, `at`, `batch`, `crontab`, `bwrap`,
    `unshare`, `nsenter`, `firejail`, `setsid`) and a write of a role marker with a file tool; the same command
    reached through another program (a script, an interpreter, a shell it starts) is not denied. A command that builds a mount
    namespace of its own controls every file the script reads, the script included. Points 5 and 6 catch what
    such a command can do to `/proc` from a user namespace (a directory in place of `/proc`, another process's
    entry over one above or over the command's own, a renamed process 1); measured on Linux 7.0, the kernel
    lets no process inside a user namespace read the namespace link of a process outside it, so no entry it
    can lay over its own says the machine's first user namespace. They do not catch a sandbox helper that
    needs no user namespace (a setuid `bwrap` or `firejail`), which can do the same to `/proc` unseen. Those
    are for the permission settings to refuse; the check is not a sandbox.
  What `--apply` writes:
  - `.delivery/watchdog/job.js`, a shim the job runs with `/usr/bin/env node`: it finds the plugin each
    run (a checkout stays where it is, unless the installed plugin is a newer version than it; a plugin installed by Claude Code is looked up in
    `~/.claude/plugins/installed_plugins.json`, so an update is picked up), then runs
    `watchdog.js run --project <root>`. No node or plugin version is pinned in the job.
  - macOS: `~/Library/LaunchAgents/com.delivery-plugin.watchdog.<hash>.plist`, a launchd agent every 15
    minutes and at load, in the project root, with the installing session's `PATH` (a shell's own outside a role session) followed by
    `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`, `/bin` and `~/.local/bin`, output to
    `.delivery/watchdog/job.log`, loaded with `launchctl bootstrap gui/<uid>`.
  - Linux with systemd: `~/.config/systemd/user/delivery-watchdog-<hash>.service` (`Type=oneshot`,
    `KillMode=process` so a wake outlives the run, `Environment="PATH=..."`) and `.timer`
    (`OnUnitActiveSec`, `Persistent=true`), enabled with `systemctl --user enable --now`. A user timer
    runs only while its user is logged in unless lingering is on. `install` reads that fact
    (`loginctl show-user <user> --property=Linger`, the account's own name) and prints it: on, with nothing to
    do; off, and what that means; or unreadable. With `--apply` a lingering that is off is turned on for that
    user (`loginctl --no-ask-password enable-linger <user>`: systemd's own policy, `org.freedesktop.login1.set-self-linger`,
    allows a user to do this for itself without a password; read on systemd 259) and the line says it was done.
    A machine whose administrator changed that policy refuses at once, with no prompt; the line then says it is
    the owner's step, once, with the exact command, and the Chief of Staff puts it in the owner queue.
  - Linux without systemd: one crontab line marked `# delivery-watchdog <hash>` (a second install
    replaces it; every `%` is escaped for cron; a crontab that cannot be read is never replaced, only "no crontab" counts as empty). Cron runs on clock minutes, so `--every` must divide the hour there (5m, 10m, 12m, 15m,
    20m, 30m, 1h).
  `--every` is 5m to 1h. The machine must be on and the owner signed in to Claude Code for a wake to run.
  A host with neither systemd nor crontab (Claude Code's cloud container) is refused with the reason:
  the watchdog cannot run on its own there, so a stopped role is woken only while someone keeps a loop
  alive; run the team on an always-on host, or run `watchdog.js run` yourself when work is due.
  Each scheduler keeps the installing shell's `CLAUDE_CONFIG_DIR`, and the shim restores it before it
  looks up the plugin or wakes anyone. Paths with spaces are quoted for each scheduler.
  `.delivery/watchdog/installed.json` records the install; the plan and the brief promise a restart only
  while it and the job file exist. An operator's own `watchdog.js wake` works without the job.
- **The team comes back on the owner's links.** After a network loss the role sessions the owner follows
  in the Claude app through Remote Control dropped, and a wake brings work back only as a headless run.
  `team-revive.js check [--json]` lists, for each role instance of the team on this host (team.json
  `host` against `DELIVERY_HOST`, else the machine's short hostname), whether a session runs in its role
  directory or inside it, or under its own name `<instance>@<team>` (`claude agents --json`; a
  role found running twice is named `Running twice:`, nothing more is started for it, nor is a
  stale one restarted while another of its sessions is live, and a start pass tells Staffing (the
  Chief of Staff on a team without one) once per pair of sessions, both named; ending one of them is
  not team-revive's), the work in flight (a bead in progress, an open pull request from a
  `team/<instance>` branch, a message or handoff waiting) and, per missing instance, the command a start
  runs. A source that cannot be read is a line that says so, never "all running"; a session list that
  cannot be read starts nothing. `team-revive.js start [--dry-run]` starts each missing instance while
  work is in flight and the owner has not paused the team: detached, in its role directory,
  `claude remote-control --name <instance>@<team> --spawn same-dir --capacity 1 --permission-mode <mode>` (team.json
  `permission_mode`, auto when unset; `default` or `manual` sends no `--permission-mode`, claude's own
  default, since claude 2.1.318's help lists `default` and its parser accepts `manual`; any other mode
  Remote Control does not take starts nothing and says why), or with `--session-id <id>` in place of the spawn flags when a Remote Control
  session is known for the directory, so the link the owner follows comes back. A same-dir server stays up
  after its session completes (claude archives the session and returns to idle); `--spawn session` and
  every `--session-id` reattach are claude's single-session mode, which exits when its one session
  completes, so a link is reattached once only, and a role whose session ran and whose server has gone
  is started again on the next pass rather than after the hour. The id comes from the
  open session's own file in Claude Code's `sessions/` (`bridgeSessionId`), else the
  `bridge-pointer.json` claude keeps for the directory under `projects/`, else the roster's
  `remote_session_id`; a start copies a newer one into the roster, and a session started under Remote
  Control (`CLAUDE_CODE_ENVIRONMENT_KIND=bridge`) records its own at its start. Both files are claude's,
  undocumented: when they cannot be read the start is a new link. Whether a reattached session joined is read
  from the role's transcript, which it writes to as it joins, not from the roster, which no role writes any more. A
  reattach whose session never joined is not tried again; the next start makes a new link. "Never joined" needs
  evidence: the start exited at once, or two starts in a row after which nothing was written, the first more than 30
  minutes ago, so a role served by its own unit does not lose its link to a network outage of up to about 15 minutes; a
  longer one can cost it, because a role whose link is dead would otherwise stay away for more than an hour. A role that
  team-revive starts loses it on one start that exits at once, also in an outage. A role served by its own unit has no
  proof that a start exited; after five such starts in a row over more than 30 minutes its link is dropped, also
  where no transcript says anything. A wake's transcript is
  passed over, and where only wakes wrote it is not known. When it is not known the link is kept, and the line says so. One start per instance an hour, six a day (a restart that moved a session onto a new release and took effect
  is not one of them, below); an instance whose last started server still runs is
  not started again, and one whose process list cannot be read (`ps` fails) is neither counted running
  nor started: the check names it. A start pass holds `revive.lock` in the watchdog directory, so the
  Chief of Staff's `start` and the host job's never start the same instance twice; a pass that finds
  it held starts nothing and names the holder's pid, and a lock older than two minutes or whose pid is
  gone is broken. A running pass refreshes its lock around each 60 s settle, so a pass that settles
  several unit starts keeps its lock however long it runs. Each start is a row in the watchdog directory's `revive.ndjson` (instance, pid,
  time, arguments, the id it reattached), its output in `logs/revive-<instance>-<time>.log` beside it.
  `claude remote-control` takes no prompt, so a session it starts comes up with no turn. The watchdog
  reads these rows: the newest start (or restart onto the installed plugin) of an instance, from two
  minutes to six hours old, whose session has taken no turn since (no reply in its transcript after the
  start; its own registration moving `last_seen` or touching the transcript does not count), wakes
  that session once (keyed on the start) with the first turn, not held by the hourly stall gate
  (hjx.1.6.12, hjx.1.6.12.2), when something waits for it: a run cut off since its last turn, work it can move, a ready
  item for a builder, a ready check for a Reality Checker, or anything else this pass has for it (a message, a handoff, a stall). An update restarts
  every role, so after a restart a stall that an earlier wake told it does not count: it comes again at its own pace. The ones whose session is open and idle and for whom nothing waits are named together on one line
  ("Restarted with no turn since: ...") and are not woken. A session that is busy, of unknown status, not open or not
  known to be is told as before. The daily plan (`plan.js today`) reads the open sessions as `check` does, so it lists none of
  the quiet ones as stalls.
  The host job runs `start` at each `run`, after the wakes and the
  automatic upgrade; the sealed test runner starts none. In a role session only the Chief of Staff may run
  `start`, and its brief runs `check` each turn; the host manager may too
  (below). Any other role session is refused by the script (`team-revive.js`), with the way out. Each host's job covers the roles
  on that host. `--project <root>` names the team to check or start from anywhere, a role directory of
  another team included.
  `team-revive.js start --only <instance> [--dry-run] [--project <root>]` starts that one role and touches no
  other: no other missing role is started and no session is restarted. It asks for no work in flight: that
  rule is for a pass that decides by itself whom to start, and a role somebody ordered has no work before its
  first start. Everything else holds it as it holds any start: the caller (the Chief of Staff, the host
  manager, or a run outside any role session), the owner's pause, one start an hour and six a day, the host's
  role-session limit, the version of the role's folder, and a session already running (said, nothing started).
  An instance that is not in `team.json`, is retired, runs on another host or is a host manager is refused
  with the reason. It exits 1 when the role does not run afterwards, with the line that says why.
  An instance of the `host-manager` role is never started here: its session is
  its own user unit's.
- **The outage drill.** Recovery after an outage is seen working once, on a host whose owner consented
  to it. `outage-drill.js plan [--cut-minutes <n>] [--record <id>]` starts,
  schedules and writes nothing: it prints the cut length, when the network comes back and when the host
  restarts, whether the consent record verifies and whether a drill already spent it, each claim a run
  left on a record (how long ago and by which run it was made, and the `rm` that clears it, or that the
  record's drill row spends it anyway), and a pre-flight
  line naming any leftover `claude` child with both `--print` and `--sdk-url` (a process-group kill can
  leave one, and it must be gone before a reattach). `outage-drill.js run --record <id> --cut-minutes <n>
  --restart` is the Reality Checker's only. Nothing refuses the command line to another role; the script
  checks its own role: the role session above the command (read as under "Which session runs the
  command"), never the command's directory or role variables, which the caller sets; any role but the
  Reality Checker's, a session that cannot be read, or no role session at all are refused. The
  control is still the consent record, below: without the owner's verified word for this drill on this host,
  nothing is scheduled or cut. `DELIVERY_HOST`, when set, must name this machine (its short hostname), and `plan` says so when
  it does not. It refuses a record that is not the owner's
  verified word, a cut outside 1 to 30 minutes, a run without `--restart`, and a second drill on the same
  record. The record must be consent to this drill: its scope carries the label `outage-drill:<host>`
  for the host the drill would cut, and the owner's own words name the network cut and the restart
  with no negation. Those words are the verified quote, or, for an answer to a confirmation, the
  question the owner was shown and the answer they picked, captured with their input; a question that
  negates the cut or the restart ("but do not restart", "without cutting") is refused as negated owner
  words are; the scope and the
  statement the recording agent wrote never count as the owner's words. Any other verified owner
  record is refused. Before it schedules anything a run claims the record with an exclusive
  `drill-<id>.claim` file beside `drills.ndjson`, so a second run started at the same time is refused; a
  run that fails before its row is written gives the claim back, and one killed between the two leaves
  it, for `plan` to show. The cut drops the session that runs it, so in this order it schedules the restore
  (`systemd-run --on-active=<n*60>s --unit=delivery-drill-restore-<id> nmcli networking on`), schedules
  the restart (`--on-active=<(n+1)*60>s --unit=delivery-drill-restart-<id>`, a minute after the network
  is back; that unit turns networking on itself before it reboots, since NetworkManager keeps its
  networking state across a reboot and a restore that failed would otherwise leave the host offline), writes the drill's row to the watchdog directory's `drills.ndjson`, and only then runs
  `nmcli networking off`. The timers are transient system units owned by PID 1, so they outlive the
  session; they and the cut need root, through `sudo -n` by default (`DELIVERY_DRILL_PRIVILEGE` replaces
  it, for example with `pkexec`, or empty under root). The sudoers rule the owner adds for the drill
  allows only its exact commands, for its own unit names: `systemd-run` with the
  `delivery-drill-restore-*` and `delivery-drill-restart-*` units, `systemctl stop` of those timers, and
  `nmcli networking off` and `on`; never a shell, `systemctl` in general or another unit. Because that
  rule lets those commands run without a password, no role types them: switching the network off, powering off or
  restarting the host, and starting or stopping a `delivery-drill-*` unit are the drill's script's alone. That is a rule.
  What refuses is only the permission rules: `systemd-run` for every role, and `sudo` for every role but the builder and the Spike Researcher.
  `nmcli networking off`, `reboot` and `systemctl poweroff` are refused to no role, so give the account that rule only
  for the drill. A schedule that fails cuts nothing and stops the
  timer made before it and the one that reported failing, which may still have been made, the restart
  first. A cut that exits non-zero or times out may still have taken the network down: it stops only the
  restart timer, runs the restore at once through the same privilege, and keeps the restore timer, so
  the network is back by the end of the cut whatever the cut did; the record stays spent. Each stop is
  checked: one that exits non-zero, times out or throws is reported as the timer that may still be
  scheduled, with its unit (after a failed cut, with the time the host would restart).
  `outage-drill.js stop --record <id>` then stops that drill's restart timer through the same privilege;
  it never stops the restore, which only brings the network back, so any role may run it. On a record
  whose drill never ran, the timer is not loaded (`systemctl` exits 5 or says so), so `stop` reports that
  no drill restart is scheduled for it, rather than warning of a timer that may still fire. The
  consent is one cut of up to 30 minutes and one restart, so an offline gap longer than the cut is
  not covered and no option stretches it.
- **A running role session moves onto a newly installed plugin.** Claude Code loads a plugin's hooks when
  a session starts, so a role session still open when a new version is installed keeps the old
  version's hooks for as long as it runs. `team-revive.js check` names such a session (`Stale:`): open in
  its role directory, the roster's `plugin_version` for that very session older than the installed
  version. `start` restarts it when it is idle between turns, read once at the pass's start and again
  just before the stop: it sends SIGTERM to the session's `claude remote-control` server, waits up to
  15 seconds for the server and its session to end, then starts
  `claude remote-control --name <instance>@<team> --session-id <its Remote Control id>` in the role
  directory, so the owner's link and the conversation come back under the installed hooks. A session
  that is busy, does not run under a Remote Control server, runs the pass itself, or has no Remote
  Control id recorded is not stopped, and the check says why; a server that does not stop gets no
  second one (a `restart-failed` row); a server that stopped but whose new one did not start is a
  `restart-failed` row with the error and the server stopped, counts against the caps like a start,
  and the next pass starts the missing session once the hour has passed. A restart is a `restart` row in `revive.ndjson` (from and to
  versions, the server stopped). It counts against the same one-an-hour, six-a-day caps unless it moved the session
  onto a version it had not run and took effect: no `failed` row names it, and the session was then seen on that
  version, by the session open now or by a later restart that found it there. So any number of releases in a day
  are all taken, a second one within the hour included, while a loop on one version, a restart that went down and
  one nothing shows took effect all still count, and the owner's restart of a current session still waits the hour.
  A session whose turn has ended may have left a run going in the background, a test run or an agent. A restart for an
  update waits for it, and the line says for what and until when: at most 2 hours from the install of the update, or from
  the first pass that waited where that time is not known, and an update that follows does not move the bound on (a
  `restart-waits` row). The next pass after the bound restarts the session. What it cut off is in the `restart` row (`cut`) and
  on the "Restarted:" line; Claude Code itself tells a reattached session, and one that takes no turn is told in its first
  wake. The whole transcript is read, up to 64 MB; when it cannot be read, or is longer, the session is restarted and a
  "Not known:" line says so. A command that was moved to the background when its time ran out counts for 2 hours, not for the limit it
  has used up. A `watch.js until` wait left in the background is not waited for: it loses no work. The owner's own restart (`host-manager.js restart`, the
  confirmed ones of `start.js --migrate --apply`) or stop waits for no run, whether or not the role holds work;
  `--down-only` and every automatic pass wait.
  A restart onto
  a version whose session still records the older one afterwards is not tried again. The owner's pause
  holds restarts; work in flight is not needed.
  A session whose process started after the install that serves its role directory recorded the installed version
  (`installed_plugins.json` `lastUpdated`) loaded that version's hooks, so it is not stale even when its roster
  `plugin_version` is older: a restart does not rewrite it, only `team-join.js register` does.
- **The host manager: one session per machine.** `host-manager.js` serves every product team on the
  machine. Its team list is the union of `${XDG_CONFIG_HOME:-~/.config}/delivery/host-teams.json`
  (`{"teams": [<project root>, ...]}`, to which `watchdog.js install --apply` and `host-manager.js
  install` add their project, once, sorted) and the `WorkingDirectory=` of every installed
  `delivery-watchdog-*.service`; the file keeps a team listed after its host job unit is gone.
  Each time the plugin writes that file it keeps copies beside it, `host-teams.json.bak-1` (the newest) to
  `.bak-5`: the list before the write and after it. A copy that cannot be written is
  said and never keeps a team off the list. Nothing puts a copy back by itself; `look.js` says when
  the list is gone, damaged or shorter than a copy, and names the copy to put back.
  `status [--json]` prints, per team, `<team>: <n> of <m> sessions running; down: <instances>; holding
  work: <instances>` (from `team-revive.js`'s own reading of sessions and work: an in-progress bead
  assigned to the instance, a message or handoff waiting for it, a pull request from its `team/`
  branch), and per host job unit `<unit>: running` or `stopped since <time>` (`systemctl --user show`);
  each source it cannot read is a `SOURCE UNAVAILABLE: <what>` line and is never counted as running.
  `restart [--down-only] [--json]`: without `--down-only` it is the owner's restart of the team, run
  only on the owner's own message in the host manager's session; a request from anyone else gets
  `restart --down-only`, which keeps the tick's rule (it starts what is down or silent and stops nothing
  that runs). The owner's restart restarts every installed host job,
  running or not: `systemctl --user restart` of its timer and of its path unit, then one run of its
  service (`systemctl --user start --no-block`); a job whose timer does not restart gets no run, and
  the reply says why. It then runs every team's start pass (`team-revive.js`, its caps applying): the
  instances that are down and hold work are started (a start a cap holds is named with when it may
  run), and every instance that is running and holds work is restarted onto the installed plugin,
  even when it runs that version already, through `team-revive.js`'s stale-session restart and all
  of its rules: only a session idle between turns, read once and again just before the stop; its
  Remote Control server stopped, then a new one started that reattaches its recorded Remote Control
  session (`--session-id`); one role at a time; a `restart` row in `revive.ndjson` (marked `forced`)
  that the hourly and daily caps count. A busy session is never stopped: the reply names it
  `Busy, not restarted now:` with the reason. A session with no Remote Control server, no recorded
  Remote Control session id, or running twice is `Not restarted:` with the reason, and one a cap
  holds is `Not restarted now:` with when it may run. An instance that runs and holds no work is
  `Not restarted (no work held):`. After the starts and restarts it reads again every 10 seconds until
  each session it started or restarted is listed and each host job whose service it ran for a
  silence has written a new pass, inside one 5 minute window counted from the restart's start, every
  team's start pass included (the call can take that long, and a start that exits at once is named
  as failed rather than waited for). The reply's first line is the installed plugin version
  (`Installed delivery plugin: <version>.`). An instance is `Back:` only when that read lists a
  session in its role directory and the roster records, for that session, the installed plugin
  version (a restarted one `Back: <team> <instance> is back on <version>`, never confirmed by the
  session it replaced); otherwise it is `Not back: started (pid N) but not listed after
  <duration>`, `Not back: running an older plugin (<version>, installed <version>)`, or the reason it
  was not started. Each host job is `Restarted:` when its timer runs in the read after, else named
  with what that read shows. Only when no host job is installed and no role holds work does the reply
  say `Nothing to restart:`. An instance that is down and holds nothing is listed and left down.
  `tick`, run every five minutes by `delivery-host-manager-tick.timer`, finds three silences of 30
  minutes: an instance holding an in-progress bead with no bead note and no watchdog wake, either down
  (it runs the restart) or still listed as running, and a team's host job that has written no pass to
  its `job.log`. An instance still listed is never stopped or started by the tick, since its session
  may be in the middle of a turn: the alert says what is silent, since when, and that the owner can ask
  the host manager to restart the team. The tick restarts only what is down or silent: never a
  running session on the installed plugin, and never a host job that is running. The outage ledger,
  `${XDG_STATE_HOME:-~/.local/state}/delivery/host-manager/outages.ndjson`, keeps one outage per
  silence, keyed by team and instance or by team and host job: an `open` row when that silence is
  first seen, an `alert` row on the pass that opened any (one alert, naming those), and a `close` row
  on the first pass that no longer finds it. A second tick during an open outage restarts again but
  alerts only for a silence not already open, and each outage closes on its own. An alert names what
  came back and what did not; when nothing was started it says why. The alert goes into the inbox of each `host-manager` instance of the teams on this host,
  which that team's watchdog hands to the session as a wake, a resume of it or a copy when it is open,
  not as a line in the open Remote Control conversation; with no such instance the ledger row is the
  only record.
- **A role a user unit serves.** A role whose role directory is the `WorkingDirectory=` of a service
  in `~/.config/systemd/user` is served by that unit (`lib/team-revive.js` `servingUnits`): the
  plugin's own when its `ExecStart=` runs `host-manager.js run-session`, one the plugin did not write
  when its `ExecStart=` runs `claude remote-control` itself. Such a role has one start path, its unit:
  no start pass, stale-session restart, watchdog wake, `start.js --launch` or host manager restart
  starts it in a scope of its own or in a wake beside the unit, which would put a second session in
  one directory (on a real host, a hand-written Chief of Staff unit beside a scoped start failed with
  "This folder is already served" and restarted over 5,000 times). A missing role the plugin's own
  unit serves is started with `systemctl --user reset-failed` and `systemctl --user start <unit>`, a
  `start` row with the unit and `via: unit` under the same caps (one start an hour, the daily cap); a
  missing one a unit the plugin did not write serves is named with its unit (`not started: it is served
  by the user unit <unit>`) and nothing is started; with both units on one directory, it is named as two
  start paths and the plugin starts neither. A watchdog wake for such a role starts no session (`Not
  woken: ... served by the user unit <unit>`); a live session of it still gets the wake as a message.
  One on an older plugin, or one the owner's restart asks for, is restarted only through the plugin's
  own unit, by every start pass and by the automatic upgrade (0.65.22: the Chief of Staff's unit was left on the
  old version until a person restarted it), never by a pass run inside that very session, which prints the one
  command that restarts it last (`systemctl --user restart <unit>`, only when its session is idle on the read just before, a
  `restart` row with the unit; busy, it is named busy and not restarted). The owner's pause means no role
  session is started or woken and no work moves; it does not hold this restart (0.65.24): a session already
  running and idle on an older plugin, served by the plugin's own unit (in practice the Chief of Staff, up under
  a pause as the owner's channel), is restarted onto the installed plugin through that unit under the pause, with
  the same checks and caps, and the line says so (`under the owner's pause: it was running and idle, and the
  restart starts no work`). Under the pause that restart is made once for an installed version: its `restart`
  row carries `under_pause`, and a restart onto that version that did not take (the unit found its session live
  and left it) is not made again while the pause holds; the line says `under the owner's pause a
  version is tried once`, and it waits for the pause to lift or for the next version. A restart that failed to
  be made (`systemctl` answered with an error: a `restart-failed` row) is not that one attempt: it is made again
  at a later pass, held like any start to one an hour and the day's cap. Under a pause a missing role is still not started, a busy session waits, a session
  outside a unit (whose restart stops its server and starts a new one) and the owner's restart of a session
  already on the installed plugin wait for the pause to lift, and a pause that cannot be read restarts nothing. A role served by a unit the
  plugin did not write is never restarted: the reply names it (`served by <unit>, which the plugin did
  not write; not restarted: <the fix>`), and with both units on one directory neither is restarted. The
  unit file is read as systemd reads it: `%h` and `~` are the home, `%%` one `%`, and a quoted word one
  word (`--name "Chief of Staff"`). A unit the plugin did not write that `systemctl --user is-enabled`
  and `is-active` say is neither enabled nor active (stopped and disabled, as the fix says) no longer
  serves its directory, though its file stays; a state that cannot be read counts as serving. The
  plugin's own unit stays its role's start path while it rests inactive. The plugin never edits, stops, disables or removes a
  unit it did not write: `start.js --check` names it, one `role unit <instance>` row per role directory
  a unit serves on this host, a warning with the fix: stop and disable that unit (`systemctl --user
  disable --now <unit>`), then, for the Chief of Staff, install the plugin's own (`host-manager.js
  install-role --project <root>` through the project's launcher). The plugin's own unit alone is a pass
  row.
- **The Chief of Staff's own unit.** `host-manager.js install-role [--dry-run] --project <root>
  [--instance <id>]` writes `delivery-role-<instance>-<team tag>.service` (the tag is the watchdog's,
  from the project root, so two teams' units on one machine never share a name) for the team's Chief
  of Staff on this host, whose role directory must hold its role marker. It runs `host-manager.js
  run-session --project <root> --instance <id>` in that directory through the project's launcher, so
  it starts by the host manager's rules below (the recorded session reattached once, otherwise a server
  that stays up, never beside a live session, exit 3 when one is live), named `<instance>@<team>` and
  recorded as `role-unit-session` rows of `revive.ndjson`. It has the same bounded restarts
  (`Restart=always`, `RestartSec=30`, `RestartSteps=5`, `RestartMaxDelaySec=30min`,
  `StartLimitIntervalSec=15min`, `StartLimitBurst=5`), `KillMode=process`, and `TasksMax=1000`, the
  limit `lib/service-limits.js` asks of a unit that holds one role session; claude replaces run-session
  (`process.execve`), so it runs in the unit's own cgroup. It reloads systemd and enables the unit,
  starting it at once only when no session of the Chief of Staff is live (otherwise the start pass
  starts it through the unit once that session is gone), or when its only open session is a stale
  holder (below), which the unit's run-session then replaces; install-role then prints the lost-messages
  warning.
- **The host's role-session limit.** Every path that starts a role session (`start.js --launch`,
  `host-manager.js run-session` and `install-role`, and the start pass of `team-revive.js` that the watchdog
  and the host manager run) first counts the Remote Control servers this machine already runs, across
  every team on it: processes whose program is `claude` with `remote-control` among their arguments (the
  shell a command was started from is not counted again). The limit is `budget.role_servers_cap` in
  `team.json`, a whole number of at least 1 (any other value is a manifest problem naming the key); unset,
  it is 8, and new manifests record 8. At the limit nothing starts, and the output says
  `Not started: this host runs <n> role servers and the limit is <cap> (budget.role_servers_cap in
  team.json, <set there|default>); starting <instance> would make <n+1>. Stop one, or raise the limit.`
  A process list that cannot be read is never counted as none: nothing starts and the output says why.
  `--launch` counts once for all the roles it would start and starts none of them when they would pass
  the limit (exit 1); `--launch --dry-run` prints `role servers on this host: <n> running; the limit is
  <cap> (budget.role_servers_cap in team.json, ...)` and what it would refuse. `run-session` exits 1 with
  the line (a session that replaces one it stopped adds no server and is not held); `install-role`
  enables the unit and leaves it stopped with the line; the start pass holds that role with the line and
  a `held` row (`held: capacity`) in `revive.ndjson`, and starts it at a later pass once the host is
  under the limit. A stale holder's replace and a restart the owner confirmed in `start.js --migrate
  --apply` stop one server and start one, so the limit never holds them. A role whose own server still
  runs in its role directory with no open session is one of the servers counted; held at the limit, the
  line goes on `One of them is <instance>'s own Remote Control server (pid <pid>), running in its role
  directory with no open session, so it counts against its own start: stop it (kill <pid>) and
  <instance> starts in its place; or stop another, or raise the limit.` The front door is not a role
  server and is not counted.
- **Onboarding a product on the owner's record.** The owner asks the Chief of Staff in chat to onboard a
  product; it records their words and runs `start.js --project <its project repo> --owner-record <dec-...>
  --record-project <its own project root> [--product-repo <path|url>] [--host <name>] [--prefix <p>]`, with
  no terminal and no typed answer. Only the Chief of Staff's session takes this path, and never with
  `--launch`, `--keep-alive`, `--migrate`, `--check` or `--launcher`; in the owner's own session `start.js` runs as before. The record must verify in the store
  named (a record id is unique only within one store), rest on the owner's own captured words, carry no
  negation, and ask to onboard (`onboard ...`, or setting up a team); it must name the product (the project
  repo's path or folder name, or the product repo's name), and any other path or repository address in it
  refuses it. A preset or models the record names ("full preset", "quality models") are used, and a flag
  that says otherwise refuses it; the rest are today's defaults or the flags given. It writes the manifest,
  the beads database (never the Chief of Staff's own: its `BEADS_DIR`, `BEADS_DB`, `BEADS_ACTOR` and project
  variables are left out) and the role directories, and installs the plugin for each role folder only
  (`claude plugin install delivery@ai-augmentation-systems --scope local`, run in that folder; one already
  installed for it is left). It prepares no Chief of Staff directory, since the Chief of Staff that
  onboarded the product answers for it: the new manifest's `chief-of-staff` role is written
  `"retired": true` with `"served_by": "<that session's project root>"` (an absolute path; any other
  shape is rejected by the manifest check, and beside a Chief of Staff that is not retired it gives the other project no right). Team status then shows the row as `served by <that project>`,
  never missing, and warns when that project has no readable manifest or no Chief of Staff that runs. It
  starts no session: it prints the start commands. Anything
  refused writes nothing and names its reason, a machine without `bd` or `uv` included. `prepare-role.js` admits the Chief of Staff on such a record,
  read again for the project it prepares.
- **The front door.** One Remote Control server per host that belongs to no role and takes the new
  sessions the owner starts from the Claude app, each in a worktree of its own, so a host whose role
  servers are all full still has a place to start one from the phone. It runs as the user unit
  `delivery-front-door.service`: `claude remote-control --name <host> --spawn worktree --capacity 4` (the
  owner's 4), in `<state dir>/delivery/front-door` (`$XDG_STATE_HOME`, else `~/.local/state`), outside every
  role directory, which the install makes a git repository with one empty commit (worktree mode needs
  one); `Restart=always`, its restarts bounded as the host manager's. `start.js --migrate` lists it on a
  line of its own: `front door: absent`, `installed`, `out of date`, or `a hand-written listener (<unit>),
  left alone` (a user unit the plugin did not write whose `ExecStart` runs `claude remote-control`, such as
  `claude-rc.service`), with the command that installs it. Installing it is the owner's choice, as for any
  missing unit: `start.js --migrate --apply --install front-door`, at a terminal and outside every role
  session, shows the command line, the directory, the unit file and the undo, then asks; it installs only
  on a typed `y` or `yes` (default no). An owner who is not at the host's terminal (on the phone) says yes
  to the Chief of Staff instead, which records it; the host manager then runs `start.js --migrate --apply
  --install front-door --owner-record <dec-...> --record-project <the store that holds it>`, with no
  terminal. The record must verify in that store (`operator.js verify`; a record id is unique only within
  one store), rest on the owner's own captured words, and the owner's quote must name installing the front
  door with no negation; a record made on another host does not install this one's. Any other record, or
  none that verifies, installs nothing and says why. The run prints the same command line, unit and undo,
  names the record and the owner's words at the step, and answers every other step no (those stay a typed
  yes at a terminal). Only the host manager's role session may run it; the typed-yes path is unchanged.
  The writer is `host-manager.js install-front-door --project <root>`;
  with `--dry-run` it prints the unit and the undo, writes nothing and runs anywhere, a role session
  included. A hand-written listener is never edited, stopped or disabled. The undo, printed before the
  question and after the install: `systemctl --user disable --now delivery-front-door.service`, `rm -f`
  the unit file, `systemctl --user daemon-reload`, `rm -rf` the directory. Once installed, the watchdog's
  pass starts it again when it is down or failed (after its service-directory entry is read; a
  `front-door-start` row in the revive ledger); it never installs it. The front door is told by its
  directory, not its name: it is not counted against `budget.role_servers_cap` (the limit check, the dry
  run's count and the `Role sessions on <host>` line), and the places table shows it as `front-door` with
  its capacity and free places.
- **Free session places per host.** A place is room for one session on a Remote Control server; the
  Claude app refuses a new session on a machine ("Max sessions started") when every server there is
  full. `team-status.js` (and so `/delivery:team`) prints `Places on <host>` for the host it runs on: one
  row per server with its name, directory, kind (`role` for a server with `--capacity 1`, `front-door` for
  the server in the front door's own directory, whatever its name, `other` for any other) and `<used> of <allowed>` (a server started without
  `--capacity` holds 32), then `<host>: <used> of <allowed> places used, <free> free for sessions started
  from the Claude app`. A used place is an open session (`claude agents`) running under that server.
  Free places are not room for role sessions: beside them, labelled apart, `Role sessions on <host>: <n>
  running; the limit is <cap> (budget.role_servers_cap in team.json, <set there|default>)` gives the count
  and limit every role start checks (above), with `; at the limit, no other role session can start` when
  it is reached. Both come from one read of the process list; a role count that cannot be read prints
  `Role sessions on <host>: could not be read (<why>); the limit is set by budget.role_servers_cap in
  team.json`, never a number. When none is free it adds: `No place is
  free on <host>: every session place is in use, so a session cannot be started from the Claude app
  there. Stop an idle role session (start.js --migrate shows which), or install the front door (start.js
  --migrate --apply).` A process list or session list that cannot be read prints `Places on <host>:
  could not be read (<why>)`, never a count. Another host of the team prints `not read from here`: run
  `team-status.js` there. Reading the places changes nothing. The owner's briefing (`plan.js brief`)
  carries one line per host: `<host>: <used> of <allowed> places used, <free> free for sessions started
  from the Claude app.`, or `<host>: no place is free to start a session from your phone, until the team
  stops an idle role session or installs the front door.`; for the host it is read on, a line of its own
  follows: `Role sessions on <host>: <n> running; the limit is <cap>.` (`, so no other role session can
  start` at the limit), or `Role sessions on <host>: could not be read.`
- **A stale holder does not keep a role's place.** A role session is a stale holder when it is the
  role's only open session, it is idle between turns, and the roster has no live entry for it: the role
  is not on the roster at all, its entry names no session or another session, or its `last_seen` and its
  transcript file are older than the team's quiet time,
  `stall_hours` (a goal field the owner sets, 2 hours by default; the same window decides "live" in
  `team-status.js`). Each role directory is one Remote Control environment with one place, so such a
  session would block the role's start while doing no work. When the Chief of Staff's or the host
  manager's unit runs `run-session` beside a stale holder, it is replaced instead of `already runs as
  ...` and exit 3, only when all of these hold: run-session runs in that unit; the session's Remote
  Control server is known and runs in no service unit; no unit the plugin did not write serves the
  directory; and a fresh second read of the sessions and the roster still finds it the stale holder.
  Before the stop it prints `Messages sent to <instance> that it has not read yet are lost when it is
  replaced; the new session starts without them.`, then stops that server, writes a
  `role-session-replaced` row to `revive.ndjson`, and starts the unit's own session. A busy session, an
  idle one live on the roster, two open sessions, or anything that cannot be read keeps exit 3 and
  `already runs as ...` as before; a list of sessions that cannot be read replaces nothing and says
  so. `start.js --migrate` lists a stale holder as its own row, `stale holder`, with that warning and the
  step that replaces it, whatever plugin it runs and whether or not it ever registered (a session that
  is not on the roster is `not registered` only while it is busy); `--migrate --apply` offers that step
  (see below). While a unit the plugin did not write serves
  the same directory it installs nothing and names that unit with the fix. `start.js --launch
  --keep-alive` runs it before the launch on a host with systemctl, so the launch leaves the Chief of
  Staff to its unit. Install-role is refused in every role session, and run-session runs for the Chief
  of Staff only in its own role (or outside any role session, as its unit runs it).
- **The version a running session loaded (0.65.22).** `prepare-role.js` keeps a `plugin_installs` list in each role folder's marker (`{ version, at, prepared }`, one entry per version the folder was prepared on, `at` the install's time from the install record, `prepared` the time the folder was prepared for it). `versions.js`, the upgrade and the start pass read the entry in force when the session's process began (`startedAt` in `claude agents --json`): a process started between install N and install N+1 loaded N, and so did one started after install N+1 but before the folder was prepared for it. A folder with no history reads as the installed version when the process began after the install, and as "an older version (not recorded)" when it began before; the roster's `plugin_version` (what a session registered, not what it loaded) is never shown as the loaded version.
- **The host manager on an older plugin.** Its `delivery-host-manager.service` is the plugin's own
  unit, and it is moved onto the installed plugin through that unit on every start pass (the
  watchdog's each run, and the owner's restart), not only the owner's: a host-manager session whose
  roster entry records a plugin version below the installed one is restarted with `systemctl --user
  restart delivery-host-manager.service` only when a fresh read of the sessions, made just before,
  finds it idle (a `restart` row with the unit, from and to, and the session it meant to replace as
  `from_session`; the same caps as every restart). A unit restart after which that same session is
  still the open one did not take (the unit's run-session found it live and exited 3), so it does not
  hold the next try: once the start caps allow, a later pass or the owner's restart restarts the unit
  again; only a restart that brought up a new session that still records the older version is not
  tried again for that version, as for every role. Every start or restart through the plugin's own
  unit (this one, and a missing role's start) is settled as a spawned start is: the pass waits the same
  60 seconds and reads `systemctl --user is-active <unit>`; a unit not active by then (inactive, failed,
  or still activating, as a session that exits within seconds leaves it) gets a `failed` row naming the
  start, the reply says `Failed`, and the next pass tries again instead of holding the hour; the daily
  cap still counts it, so a unit that keeps failing stays bounded. An answer that cannot be read is not
  judged. Busy on
  either read, it is named and left; with that unit not installed for its role directory it is named
  and left, since nothing else restarts it; a unit the plugin did not write on that directory is
  named with its fix, as above, and nothing is restarted. Its server is never stopped and no session
  is spawned in a scope for it, and a start pass never starts a host manager that is down: its unit
  does. A host manager on the installed plugin is left as it is.
- **The host manager's units.** `host-manager.js install [--dry-run] --project <root> [--instance <id>]`
  takes the role directory of that team's `host-manager` instance (the roster's, else the team layout's)
  and writes three systemd user units: `delivery-host-manager.service` runs `host-manager.js
  run-session` there through the project's launcher. At each start, run-session reads the Remote Control
  session last recorded for the role directory (claude's pointer, else the roster) and starts by the
  same rules as `team-revive.js start`: a recorded session not tried yet is reattached once
  (`claude remote-control --name <instance>@<host> --session-id <id>`); with none recorded, or when the
  recorded one never joined or already ran (a reattach is single-session and ends after its task), a
  server that stays up after each task (`--spawn same-dir --capacity 1`); always in the team's
  permission mode. Each start is a `host-manager-session` row of the team's `revive.ndjson`, with the
  dropped id and why, so the once-only rule holds across the unit's restarts. The project's launcher
  replaces itself with the script it runs (`process.execve`), and run-session replaces itself with
  claude, so the unit's main process is the `claude remote-control` session itself, never the launcher
  or a node waiting on it: a stop or restart of `delivery-host-manager.service` stops that session, and
  no host-manager claude is left running outside the unit. On a node before 22.15, which has no
  `process.execve`, the launcher runs the script as a child as before, and run-session starts nothing
  and says so, since claude as its child would outlive a stop of the unit and the next start would add a
  second host manager. Before it starts, run-session lists the
  open sessions: one live in the host manager's role directory or under its name `<instance>@<host>`
  means no second session (one live session per role), and so does a list that cannot be read. A live
  host manager is exit 3, a success the unit does not restart (`SuccessExitStatus=3`,
  `RestartPreventExitStatus=3`): the unit rests inactive, so it never runs into its start limit and the
  watchdog's reset; the watchdog's next pass starts it once again. One exception replaces the live
  session: when run-session runs in the unit and the one live host-manager session's `claude
  remote-control` server runs in no service unit at all (its `/proc/<pid>/cgroup` holds only scopes and
  slices under the user manager: a session started by hand in a terminal or login session, a role
  scope, one an older unit left behind), no unit the plugin did not write serves the host manager's
  directory, and a fresh second read of the sessions finds it idle, run-session stops that server (the
  same stop, and wait for the server and its session to end, that team-revive's restart uses), writes a
  `host-manager-replaced` row, and execs the unit's own session as above, reattaching the recorded
  session once. A leftover is replaced the same way: a server in `delivery-host-manager.service`'s own
  cgroup (and no other service's) that is not the unit's main process, as `systemctl --user show
  delivery-host-manager.service -p MainPID --value` reads it (0 while the unit is down, or another
  process). A unit stopped with `KillMode=process` leaves its processes in its cgroup, so a session an
  older unit left there is moved onto the unit's own session, idle only, with the same row (marked
  `leftover`). A server that is the unit's main process, a MainPID that cannot be read, a server in
  any other `.service` (one the plugin did not write: the plugin never stops what such a unit runs), a
  hand-written unit on the directory, busy on either read, a cgroup or process list that cannot be
  read, or two live sessions: exit 3, nothing changed; a server
  that does not stop: exit 1, and no session is started beside it. A list that cannot be read is a
  failure, and `Restart=` tries again later. Its restarts are bounded:
  `Restart=always` with a delay growing from 30 seconds to 30 minutes over 5 restarts (`RestartSec=30`,
  `RestartSteps=5`, `RestartMaxDelaySec=30min`, systemd 254 and later; an older systemd warns of the
  two keys and keeps 30 seconds), and at most 5 starts in 15 minutes (`StartLimitIntervalSec=15min`,
  `StartLimitBurst=5` in `[Unit]`); `KillMode=process` (the sessions a restart starts outlive a restart of the unit),
  `TasksMax=4096` (its own unit, outside every host job's cgroup) and `WantedBy=default.target`;
  `delivery-host-manager-tick.service` and `.timer` (two minutes after boot, then every five) run
  `tick` through the project's launcher, so a plugin update is picked up, its output appended to
  `tick.log` in the ledger's directory, which install creates before it enables the units (systemd
  fails the service when that directory is missing). An `XDG_STATE_HOME` or `XDG_CONFIG_HOME` set at
  install is written into both services' `Environment=`, so the units read the same host file and
  ledger as the shell that installed them. It reloads systemd, enables
  and starts the service and the timer (the service is started at once only when no host-manager
  session is live and the open sessions could be read; otherwise it is only enabled, and the
  watchdog's start check, which makes the same match, starts it), and says, when lingering is off for the account the command runs as (read with
  `loginctl show-user <account> --property=Linger`, the account's own name, never `USER`), that the host
  manager starts at login and not at boot, and that `watchdog.js install --apply` turns lingering on. A host without systemctl, a team with no `host-manager`
  instance (Staffing adds one: `team-role.js add host-manager`), a role directory not yet prepared (it
  must exist and hold its role marker `.delivery-role.json`, as `prepare-role.js` writes it, naming the
  role `host-manager` and that very instance; the directory is the roster's `role_dir` when one is
  recorded) or a `team.json` that cannot be read
  (missing, not JSON, no roles list) installs nothing and says why. Install is refused in every role
  session. `watchdog.js install --apply` runs the same install when the service file is missing, and so
  does each watchdog `run` (the host job, outside any role session): when
  `delivery-host-manager.service` is missing, the team's manifest has a `host-manager` instance on this
  host and its role directory is prepared, the run calls the same install (the same reload, enable and
  start) and writes one `host-manager-install` row to `revive.ndjson` with the files it wrote. These two
  installs write only the unit files that are missing: a tick service or tick timer already there (an
  owner's edit included) is kept as it is. Every attempt that gets past the checks is one row, a write
  that fails included (the row carries the `error`, and the next run tries again). When the last
  `host-manager-install` row carries an error (an enable that failed after the files were written), the
  next run repeats the reload and the enables, writing nothing that exists. It writes a row only when
  the result differs from the last row, so an enable that keeps failing the same way is tried at every
  run but stays one row, and a new error or the success is the next. On such a retry the unit file is
  already there: when the install can no longer go ahead (no host manager on this host, its directory no
  longer prepared, a `team.json` that cannot be read, no systemctl), the run skips it, says why
  (`install not repeated (<reason>)`, or the `team.json` that could not be read), and still starts the
  unit when it is stopped. So a host manager that Staffing prepares after the watchdog was installed
  gets its units at the next run, with no step from the owner. A team with no host manager on this host,
  a role directory not yet prepared or a host without systemctl are left as they are and write no row;
  a `team.json` that cannot be read is said in the run's output, with no row. An installed unit is never
  rewritten by the watchdog; `host-manager.js install`, run by hand, writes all three. Each watchdog `run` then checks `delivery-host-manager.service` and starts it when it is
  installed and not active; a unit that hit its start limit is failed, and the pass runs
  `systemctl --user reset-failed delivery-host-manager.service` (that unit only) before the start, so it
  is tried again every 15 minutes. While a host-manager session is already live (in its role directory or
  the unit's `WorkingDirectory`, or under `<instance>@<host>`, the match run-session makes), the pass
  neither resets nor starts the unit, writes no row and says so; nor when the open sessions cannot be
  listed. One `host-manager-start` row in `revive.ndjson` per start: the host jobs restart the host
  manager and the host manager restarts the host jobs.
- **The service directory.** On a host where the owner runs a service directory (`service-directory`
  on 127.0.0.1:8085), every unit the plugin writes is an entry there: `delivery-host-manager.service`
  and its tick service and timer (registered by `host-manager.js install`), a role's own unit
  (`install-role`), each watchdog host job's `delivery-watchdog-<tag>.service`, `.timer` and `.path`
  (registered by `watchdog.js install --apply`), and the `delivery-role-*.scope` of each role start in a
  scope (registered when the start runs, under the name `systemctl --user` lists it by). Each entry is a
  dynamic one with `owner` "delivery plugin", category `delivery`, tags `systemd-user` and `delivery`, a
  `url` that names the unit (`systemd-user://<unit>`, never a network address) and a `ttl` of one hour.
  The directory's registration replaces any entry of the same name, so every registration reads this
  node's entries (`GET /api/services/local`) first: a name listed under another owner is never posted,
  and the reply (an install's lines, the watchdog pass line, start.js's line for a scope, or a
  `directory-held` row for a scope a start pass made) names it and its owner. Each name the plugin
  registers is kept on a local list, `directory-names.json` beside the host manager's state
  (`$XDG_STATE_HOME/delivery/host-manager/`, else `~/.local/state/delivery/host-manager/`), with the time
  of its last registration or heartbeat; the plugin takes a name off the list when it removes the entry
  itself, and an ended scope's name whose ttl ran out is dropped as the list is written. Each watchdog `run` registers a plugin unit file or active role scope that has no entry (so one
  written while the directory was down is registered once it is back), sends a heartbeat for each one
  that is active (the directory's health then reads the heartbeat, not a TCP probe), and removes an entry
  it owns whose unit is gone, only for a name on its local list (an entry another host or user wrote is
  left alone); a scope that ended simply expires. An entry the plugin registered that is missing while
  its ttl has not yet run out since the last registration or heartbeat was removed by someone else: the
  owner may have taken the unit out of the plugin's hands, so it is not registered again by anything
  (the watchdog pass, `host-manager.js install` and `install-role`, `watchdog.js install --apply`: no
  POST, and the reply or pass line names it), and the unit is not started, stopped or restarted, so an
  install's start of it is refused and the unit is enabled only (an entry that merely expired with its
  ttl is registered again). A directory that lost every entry does not lock the plugin's units out (its registry is a file on disk, so a plain host restart keeps it; it
  reads empty only when that file is missing or corrupt): the directory reports no start time or uptime, so a read
  in which every name on the plugin's list that is still within its ttl is missing, and no entry of the
  plugin's is listed, is taken as that loss. Its time is kept on the list; a name last seen before it is
  lost, not removed, and is registered again, so the changes go ahead, while a name seen again after it
  and then missing is refused as before. The plugin cannot tell an owner who removed every one of its
  entries at once from a lost directory, and registers them again. A unit that is not active (a oneshot service between runs, a timer's service)
  gets no heartbeat, so its entry reads up while its ttl lasts after a registration and then expires;
  the next pass registers it again: its health in the directory says the entry is fresh, not that the
  unit runs. Writes go from 127.0.0.1, which the directory lets through without a token; the plugin
  holds none. A directory that cannot be reached never fails an install or a start: the units go in,
  the reply says they were not registered, and the next pass registers them; within one watchdog run,
  after the first request that cannot reach the directory the rest of the run does not wait on it again.
  Before a start, stop, restart or replace of a plugin unit (the owner's restart and the tick restarting
  or starting a role's own unit, the owner's restart of each host job's timer and path unit and its one
  run of the job's service, `restart --down-only` and the tick starting a host job unit that is down and
  running a silent job's service once, the stale-session restart of the host manager, the stale-session replace of a role outside a user unit
  (the directory must be readable, and the scope of its last start or restart in the ledger, when it has
  one, must not be another owner's or removed; refused, nothing is stopped, with a `restart-refused` row), the watchdog's start of
  `delivery-host-manager.service`, `team-revive.js start` starting a role's own unit, an install's
  `enable --now`, run-session's replace of a leftover or
  outside session), the unit's entry is read with `GET /api/services/local`. A missing entry the plugin
  never registered is registered and read again; a missing entry the plugin registered and someone
  removed, an entry owned by anyone but the plugin, or a unit the plugin did not write, is refused, with
  the reason in the reply and a `restart-refused` or `start-refused` row that no start cap counts (a
  refused host job unit is named in the reply with its reason, and the rest of the restart goes ahead). When
  the directory cannot be read, a stop, restart or replace of a running unit is refused and the reply
  says the directory could not be read; starting a plugin unit that is down goes ahead, since after a
  host restart the directory may come up later than the host manager, with a `directory-unreachable`
  row and a `service-directory-unreachable` warning, and the next pass that reaches the directory
  registers it. `host-manager.js directory [--json]` reads this node's entries and their health
  (`GET /api/services/local` and `GET /api/health`), the plugin's own first; it changes nothing and runs
  in any role session.
- **What the host manager runs.** By its brief it writes nothing and runs `host-manager.js status|directory|restart|tick`,
  `team-revive.js check|start` (`start --only <instance>` for one role), reads of the plugin's own user units (`systemctl --user status`, `is-active`, `show`,
  `list-units`, `list-timers`), `amplifier run`, `ps`, `df`, `free` and `uptime`. A start, stop or restart of a unit goes
  through `host-manager.js`, which reads each unit's entry in the service directory first, never by hand. Any role may
  read the plugin's own units, for example `systemctl --user show delivery-host-manager.service -p ActiveState -p
  TasksMax`. These are rules the roles keep: nothing refuses `systemctl --user stop`, `busctl --user` or `claude
  remote-control` to any role. What does refuse: `host-manager.js` and `team-revive.js start` check the role of the
  session that runs them, and the permission rules refuse `systemd-run` to every role.
- **Watching GitHub within a budget (R-25).** `watch.js until <text> --every <5m> --max <2h> -- gh <read>`
  repeats a gh read until its output shows `<text>` (a pattern, any case), exit 0, or the time limit
  passes, exit 1. Outside a project its cache is a private folder in the temporary directory (0700,
  files 0600), not reused when it is a link, another user's or open to others. It refuses a watcher with no exit condition, no time limit, a limit over 6 hours or
  an interval under 4 minutes, anything but a gh read, and gh's own polling flags (`--watch`, `-w`,
  `--interval`, `-i`). `watch.js gh <read>` is one read. Both go through `.delivery/cache/gh/`
  (gitignored), shared by every role on the host and fresh for 4 minutes (the one query per 4 minutes
  of R-25), keyed by the read, its repository (`-R`, `GH_REPO`, else the working directory gh resolves
  it from) and its host (`GH_HOST`); a read that names no PR (`pr checks`, `pr view`) keeps its
  checkout and branch in the key even with `-R`. It is kept with its exit status (a read cut short is
  never kept), so a pending check or a rate-limit error is
  shared for the window too; one caller refreshes an entry while the others wait for its result;
  entries older than an hour go and at most 500 stay. The briefs tell roles to use it instead of
  `while ... sleep`, `watch -n` or a polling Monitor.
- **What rests on trust.** The transcript format and the `claude agents --json` fields are
  undocumented; a change in them makes the limit stall silent or a wake an alarm only, not wrong. The
  wake log is not chained. A wake means the command started, not that the session acted: the next check
  still reads the beads. A builder runs arbitrary code on the host; the
  script stops the watchdog paths, not a session started another way (`claude --resume`, which nothing refuses).
- **Not yet.** The typed judge's `stalled` score on notes that do not move (R-04), merged-not-deployed
  over 20 minutes as a stall, a red main as a reason to hold the P0 alarm, a polling warning when the
  command starts rather than from the transcript, and a wake across hosts (each host's job wakes its own
  roles).

### Steward notes

The delivery plugin must be installed on the machine; `prepare-role` enables it for the role
directory. The scripts and the role gate read the manifest in the original project checkout. With the
watchdog job installed, that checkout follows its remote's default branch by itself (see
[Every project follows its main branch](#every-project-follows-its-main-branch)); without it, pull it
(`git pull --ff-only`) before preparing or restarting a role. The roster is per host, so
`/delivery:team` reports only roles on this host. `prepare-role` does not set a permission mode;
pass `--permission-mode` when starting the session. What is not automated yet (starting sessions,
adding hosts, deploy) is listed in [quickstart.md](quickstart.md#what-is-not-automated-yet).

## After an update

A new plugin version can leave a host with role directories prepared by the old one, units and timers written by the old one, and sessions still running it. One read-only command lists them, per product:

```
node <project>/.delivery/bin/delivery.js start.js --migrate --project <project> [--project <other product>]
```

Every product the host manager already knows is listed as well. Run it from your own shell. It changes nothing: no file, unit, timer, settings entry or session. Its only calls are reads: it reads files, runs `systemctl --version`, `systemctl --user show` (and `is-enabled`, `is-active` for a unit serving a role directory), and `claude agents --json` to list the open sessions. Per product it prints a short table, then the exact commands that fix each item, which you run yourself:

- **role settings**: each prepared role directory against what `prepare-role.js` would write now (the lane's allow rules, the permission mode, the env keys, and `enabledPlugins` only when the plugin is not enabled at user scope). Roles with the same difference share one row and one fix. Lane rules that exist under another plugin path are reported as naming the old plugin path (a re-prepare rewrites them); only rules that are really new are named. Only the names of differing keys are shown, never values. Fix: `prepare-role.js --project <project> --instance <role>`.
- **role sessions**: a session still running an older plugin, or one never registered on the roster, with how to restart it when it is idle.
- **role unit, watchdog timer, job shim, host manager units**: the plugin-written files compared with the text this version would write, plus whether the unit is enabled and active. A job shim that differs only in the plugin path it recorded when written is current: it finds the installed plugin at each run. Fix: `host-manager.js install-role`, `watchdog.js install --apply`, `host-manager.js install`.
- **not installed**: a product with prepared roles and no Chief of Staff unit, no watchdog timer or no host manager units is listed as `not installed`, not as a fault. Installing either is your choice for each product; the command is printed for when you want it.
- **hand-written**: a unit you wrote that serves a role directory is listed and never touched. So is a file at one of the plugin's own names that is not whole plugin text: a unit counts as the plugin's only when it parses into exactly the sections, keys and value shapes the plugin's units have (including those older versions wrote), every key once, every path the one this version writes for this project (a `PATH` names only directories the plugin or a login shell writes: the plugin's own, the system directories such as `/usr/sbin` and `/snap/bin`, and a `bin` directory under your home; `CLAUDE_CONFIG_DIR` and `XDG_*` are this machine's value or a path inside your home, never `/tmp` or `/etc`; a log is this version's, a project's `job.log` or the host manager's `tick.log`), no `%` specifier, every ExecStart the plugin's own command with no shell word, no drop-in directory for it that systemd reads (its own `.d`, the dash-truncated prefix ones and the type's, in the user, system, user-data and `.control`/`.attach` directories) and no unit of the same name in those directories; a shim or launcher only when its text (a difference in the plugin path it recorded when written alone is `current`, as it finds the installed plugin at each run; a path outside the plugin cache is printed with the words `points outside the plugin cache`), with the paths recorded in it masked, is one the plugin has written (this version's, or an earlier one's). A symlink, or a file with anything else in it, even one added line, is listed as `hand-written` (no fix is offered), and so is a shim or launcher whose recorded path line cannot be read as a path (`unknown`).
- **skipped**: an instance id that is not a plain name (lowercase letters, digits, dashes) is not checked, and is shown quoted.
- **unknown**: a source that could not be read (a settings file, a unit, `systemctl`, the open sessions) is named `unknown`, never counted as fine.

With nothing out of date it says `Nothing is out of date.`

### What is wrong: `look.js`

When a team does not work, this says in plain words what is broken, what holds it and what would put it right:

```
node <plugin>/scripts/look.js [--project <root>] [--json | --answer [--all]]
```

Anybody may run it, from any folder and any session: it needs no role, no permission and no file of the project. It changes nothing. Without `--project` it shows every team on this machine in short: the machine's list of teams, the teams that have an automatic job here, and the teams a kept copy of the list names.

The first line is the whole answer. Then come the problems, the worst first, each with why, the one next step, who may take it, and the command. What is in order is one line at the end. `Who: nobody may do this today` means that no command makes that repair yet, or that a limit forbids it. Where the owner's own word is enough, the exact sentence to type is printed under the problem (see [Break glass](#break-glass-break-glassjs)).

```
garden does not work: 2 problems.

1. Nobody is working: none of the 4 roles runs.
   Why: no automatic job is installed to start them.
   Next: Start the Delivery Manager first, then the others the same way. Who: the Chief of Staff of home, who is running.
   node <plugin>/scripts/team-revive.js start --only delivery-lead --project <root>
```

- **What it reads:** the team file; which roles run, what holds the start of the others, and the limit on role sessions; the plugin version of each role folder and each running session; the project folder against its remote, as last fetched (it fetches nothing); the automatic job, its last run and its last look for a new version; the owner's pause; the main build on GitHub; the work tracker, the stops in force with the area each holds, and items claimed by sessions that are gone; the machine's list of teams and its copies.
- **It answers when much is broken.** Each part is read by a process of its own with its own time limit, all at once. A part that hangs, is missing or is damaged is named (`Could not read the plugin versions: <why>`), and the others answer. What was not read is never called fine: with an unread part the first line does not say that the team works. A team file with no `product_github` is no fault: the main build is said to be not watched. A step that replaces or moves a file first keeps it beside the old one, under a dated name of its own. It ends within about 18 seconds, and usually in two or three.
- **It writes no file:** no warning, no record that it ran, and a damaged file stays where it is. Every part runs with writing turned off. One thing is not in its hands: `bd` rewrites a few files of its own database whenever it is asked anything, with the same content, also when it is started with `--readonly`.
- Exit code 0 when nothing is wrong, 1 when there is a problem or a part could not be read, 2 for a wrong option.
- **One answer (`--answer`, and `/delivery:help`).** For somebody who asks what to do, the script picks one answer for the worst thing found and counts the rest: this is normal (a pause the owner gave, or something that needs nothing from anybody); do this one thing; a session of the team does this, and which; there is nothing you can do about this yet (nobody may take the step now: what is wrong, why not, and what works meanwhile); I could not read part of this; I found nothing wrong in what I could read. Every part that was not read is named. What needs nothing from anybody comes after every problem that does and after what was not read; a pause outranks only its own team. `--all` adds the other problems in the same words. An area is named whole or only counted, and work in no named area is said as that. A tracker that ran out of time is called slow, not broken, and looking again is the step. Finding nothing is no proof that nothing is wrong, and no report can be filed from there yet. With no role running, the answer gives the step that starts one, also when no work waits. A team at rest with no work waiting is no problem: its step comes after every real problem of another team or the machine, is not counted as one, and says it is only for starting work. `/delivery:help` also says what a part of the plugin is, from this reference and from what `look.js` shows; it is not for a fault in your own product.

`/delivery:team` (`team-status.js`) is the other view: every role with its session and state, reviews, waves and budget. It asks the tracker three times and GitHub at most twice, all at once, however long the project's history is. A source that does not answer within 10 seconds is named first (`Not read: ...`), and the rest is printed.

### Break glass: `break-glass.js`

The owner has one role started, stopped or restarted at once, or the whole machine taken to another version of the plugin, from any chat of theirs on the machine, also when the Chief of Staff is down.

```
node <plugin>/scripts/break-glass.js start|stop|restart <role> --project <root> --why "<reason>"
node <plugin>/scripts/break-glass.js go-back [<version>] --why "<reason>"
node <plugin>/scripts/break-glass.js newest --why "<reason>"
node <plugin>/scripts/break-glass.js status
node <plugin>/scripts/break-glass.js close <id>
```

The session the owner speaks to runs it. It acts on the owner's words in that chat and on nothing else:

- **typed**, as a whole message of its own: `Break glass: start the Builder of my-project` (`stop`, `restart`; "please", "yes" and "now" may stand around it). Any other wording is not it;
- or **tapped**: without that sentence the command does nothing and prints a question box. The session shows it word for word, and after Yes the same command goes on. Only that question counts, with Yes as its answer.

Either must be the owner's latest message in that chat and less than an hour old. A message sent while the session was at work does not count as typed: the owner sends it again as a new message while the session is idle, or taps the box. Typed words in a background session bring the box; a tap there counts as anywhere. One yes is good for one action on one role of one project. If the try fails it may be made again on the same yes, three times at most, until an hour after the owner spoke.

**Who may carry it:** the Chief of Staff, the Product Manager, the host manager, and any session without a role. Refused: every other role, a session that a program started or drives, one started by another Claude session, a sandbox, and a terminal with no chat (there a person runs `team-revive.js start --only <role>`). A session of the owner's app through Remote Control may; one whose input or whose permission questions go to another program may not. The way the session was started shows this; it does not prove whose hand is at the keyboard. Where a session is refused for this, the owner says it in a terminal chat, or in the Claude app through Remote Control.

**Who does it:** the automatic job of the project, or of another project on this machine when it has none. The job looks at the owner's words again by itself. With no active job on the machine it is refused, with the command that installs one.

| | Break glass |
|---|---|
| The limits on starts (one an hour, six a day) | lifted, for the named role |
| Work in progress | not asked |
| The owner's pause | holds a start and a restart, also when it cannot be read; a stop goes on |
| The plugin version of the role's folder | holds |
| A role that runs already, or twice; sessions that cannot be read | holds |
| The limit on role sessions of the machine | holds |
| A unit the plugin did not write, a role of another machine, a retired role | holds |

- **Stop:** the role stays down until an hour after the owner spoke. The automatic job starts and wakes it only after that, or after a later start by break glass. That holds also when the stop itself did not go through (the reply says until when), and when the record is damaged, for every stop in it that can still be read. When the record cannot be read at all, no stop can be honoured, and `look.js` says so. For longer, use the pause.
- **Restart:** everything a start asks is asked first, who may start sessions and whether another start is under way included; only then is the role stopped and started. A role that was down is only started. When it does not come back, the reply begins with `Down:`.
- **The reply** says how the role is after the try, from a new look at its sessions, its last server and its unit, not from which step failed: it runs, it is `Down:`, or `Not known whether` it still runs or came up. The record, `status`, the briefing and `look.js` say the same. `It still runs a minute later` stands there only when that was read. While a try is under way, or its end was never recorded, `status`, the briefing and `look.js` say how it ended is not recorded yet.
- **Only the role it names:** the use of break glass wakes and starts nobody else. The Chief of Staff's message about it goes with its next wake and is no reason for one.
- **The record** is `break-glass/ledger.ndjson` in the machine's state folder of the plugin (`~/.local/state/delivery`), written before anything is changed; when it cannot be read or written, nothing is done. The Chief of Staff gets a message about each use, the next briefing says it, and `look.js` shows the last day. `close` ends an opening before its hour; it never ends a stop or a held version.
- Exit code 0 done, 1 not done, 2 wrong use, 3 the box is to be shown, or the job is not finished yet (`status` says how it ended).

**The version of the plugin, for the whole machine.** `go-back` takes every project to an earlier version that worked here and holds it there; `newest` installs the newest one, and ends a hold. The words count as above, with these differences:

- The sentences are `Break glass: go back to <version>` and `Break glass: install the newest version`. When the last change of the newest version is not on record as reviewed on this machine, that sentence is not enough and the box is needed; the box says so.
- The yes names the version that is gone to. `go-back` takes the newest earlier version that ran here for an hour or more without a failure (`good.json`, below), or the one named in the command if it is kept as well. The job asks again whether it is kept and worked. When the newest version changed before the job ran, it asks again.
- There is no box when there is nothing to do: no earlier version has worked here, the oldest kept one runs already, or the newest one does. While `FLOOR` is `null` (below) no version can be gone back to, and the command says so.
- Words older than what was last done to the version of the machine count no more, so an old yes in another chat neither begins nor ends a hold. When the date of what was last done cannot be used (there is none, or it is ahead of the clock), nothing can be compared with it: then only a new answer to the box counts, and the box says so. Nobody but the owner ends one: `close` refuses it.
- The job takes the lock of the automatic upgrade first and waits up to 100 seconds for it; when an update is under way longer, nothing is done and the yes stays good. The same pass then makes the installs. The reply says that it began and, when that comes in time, how it ended: on how many folders, which one failed and why, and how many sessions still run the other version. `status` exits 3 until it is over. The same command, run again meanwhile, says how it goes and uses no yes. `Not done` means that nothing was changed, or that this pass could not bring every folder there and the next one tries again; a step that failed after the change is said beside `began`. A folder that fails is tried at every pass.
- From one hold to another, the new one stands before the earlier one is closed; when it cannot be set, the earlier one is put back.
- A launcher, job file or role gate that somebody changed by hand would not know the hold. The box then says that such files are written anew; the old text stays beside each, as `<file>.old-<time>`.
- When the record is damaged, nothing is installed while a hold cannot be matched. The owner's yes still works: the damaged file is kept beside the record as `ledger.ndjson.damaged-<time>`, a new record is begun, and stops that can still be read stay in force. No words from before the new record count after it, for a role neither, because what the damaged one held may not all be known.
- When the record is damaged and there is nothing to install, `newest` asks for that alone: the box says that the record is begun anew and that no version changes, and only a Yes to it counts, not the typed sentence. It goes the same way otherwise, and needs no network. While a version is held this is not offered: installing the newest ends the hold and begins the new record together. Until then every request about a role is refused before the owner is asked; the refusal, `status`, the briefing and `look.js` name this way out.
- The owner is told once of every begin and end, whoever asked for it: one Chief of Staff of the machine (of the first project that has its own) gets a message to pass on, with the words it rests on and what to do when the owner did not ask. An open session is woken with it; nobody is started for it, and the next briefing says it.
- While the machine is held, `status`, that Chief of Staff's briefing and the first line of `look.js` say `Held on 0.65.74 since 25 Dec, on your word; the newest is 0.65.77.` The hourly look reads what the newest is and installs nothing. When it is newer than the version that was left, and not known as not reviewed, that Chief of Staff is asked to show the owner the box for `newest`: once for each version, and at most once a day.
- All this is done by the automatic job. If the job of an installed release cannot load, going back needs a terminal. The hourly job installs the newest release again, so follow the three parts in this order.

  **First: stop the automatic jobs of ALL projects on this machine** (Linux with systemd):

  1. List them: `systemctl --user list-units --all 'delivery-watchdog-*' 'delivery-host-manager-tick.*'`
  2. Stop every timer and path, and the host manager's pass, which starts stopped jobs again:
     `systemctl --user stop 'delivery-watchdog-*.timer' 'delivery-watchdog-*.path' delivery-host-manager-tick.timer`
     (`delivery-host-manager-tick.timer not loaded` means there is none.)
  3. Repeat step 1 until no `.service` shows `activating` (a run under way can still install) and no `.timer` or
     `.path` shows `active`. If one does, do step 2 again.
  4. Ask no session to update or restart the plugin until you are done.
  5. After a restart of the machine or a new login, do step 2 again.

  On macOS the jobs are launchd agents. Stop them all: `for f in ~/Library/LaunchAgents/com.delivery-plugin.watchdog.*.plist; do launchctl bootout gui/$(id -u) "$f"; done`
  With cron (Linux without systemd): run `crontab -e` and put `#` in front of every line that ends in `# delivery-watchdog <id>`.

  **Second: go back.**

  Where `CLAUDE_CONFIG_DIR` or `XDG_STATE_HOME` is set, use that folder instead of `~/.claude` or `~/.local/state`. If `good.json` is not there, look in `~/.local/state`.
  A version before 0.65.81 does not know the owner's stop on new work, so its teams start new work again: if the stop is on, pause the work first.
  A version without `operator.js outside-box` does not take an answer recorded from a session outside the team and shows its question as open: do not withdraw that question there. If it is answered again there, both records count once the newer version is back: where they differ, take the older one back (`operator.js revoke`).

  1. Read the versions that worked, each with its commit: `cat ~/.local/state/delivery/host-manager/good.json`
  2. List every folder with its own install, the role folders and any project folder:
     `node -e 'for (const e of require(process.env.HOME + "/.claude/plugins/installed_plugins.json").plugins["delivery@ai-augmentation-systems"]) console.log(e.version, e.projectPath)'`
  3. Go to the marketplace's copy: `cd ~/.claude/plugins/marketplaces/ai-augmentation-systems`
  4. Fetch the commit: `git fetch --depth=1 ~/.local/state/delivery/host-manager/good.git <commit>`
  5. Put the copy on it: `git reset --hard <commit>`
  6. Go to a folder from step 2: `cd <folder>`
  7. Install there: `GIT_ALLOW_PROTOCOL=none claude plugin update delivery@ai-augmentation-systems --scope local`
  8. Do steps 6 and 7 for every folder from step 2.
  9. Run the command of step 2 again: every line must show the version you chose. (In a wrong folder step 7 says `already at the latest version` and exits 0.)
  10. Restart the open sessions: each keeps the version it started with.

  **Third: start the jobs again, only after a repaired release is out.** They install the newest release, so started earlier they bring the broken one back.

  1. Go to the units: `cd ~/.config/systemd/user`
  2. Start them: `systemctl --user start delivery-watchdog-*.timer delivery-watchdog-*.path delivery-host-manager-tick.timer`
     (Leave out the last name if there was none.)
  3. Check that the timers and paths show `active`: `systemctl --user list-units 'delivery-watchdog-*'`

  On macOS: `for f in ~/Library/LaunchAgents/com.delivery-plugin.watchdog.*.plist; do launchctl bootstrap gui/$(id -u) "$f"; done`
  With cron: run `crontab -e` and take the `#` away again.

  CI runs both programs from an installed copy of each release (`testing/version-moves.js`) and stops one that does not load.

### Every team on one version: `versions.js` and `upgrade-teams.js`

Owner rule: every team is upgraded when a release is out, and mixed versions are never allowed. The plugin is installed per role folder (Claude Code's local scope, never for all projects), so folders can drift apart. Two scripts, run by the Chief of Staff or the host manager in their lane, with no terminal and no typed yes:

```
node <plugin>/scripts/versions.js [--json] [--project <root>]
node <plugin>/scripts/upgrade-teams.js [--project <root>] [--dry-run] [--no-restart] [--json]
```

- `versions.js` is read-only. For the whole host by default (every role folder and project folder the install record or a product's manifest names; `--project` narrows to one product and says so), it lists each prepared role folder with the version installed for it (`installed_plugins.json`, local scope), the version a running session of it loaded when that is known, and the version the marketplace releases. It exits 1 and names each folder that differs from the rest, each with no install, each session that loaded an older version (`restarts when idle`), and a release it cannot read; it exits 0 only when every folder is on the released version. The last line is the command that fixes it.
- `upgrade-teams.js` refreshes the marketplace, then for each role folder runs `plugin-local.js` (so always `--scope local`, in that folder, never another scope): `install` where there is no install, `update` where the install is older. It then prepares the folder again with the new version's own `prepare-role.js`, so its settings, lane rules and brief match. A running session on an older version is restarted onto the new one only when idle, through `team-revive.js`'s stale-session restart; a busy one is listed as `restarts when idle`, and `versions.js` reports it until it has. The calling session is never restarted by it: the one command that restarts it, last, is printed. It is safe to run again. If any folder fails, each is named, the exit is 1, the sessions of that project are not restarted (those of the others are), and `versions.js` keeps failing until it is fixed. Exit 0: every folder is on the release and no session waits; 3: every folder is on the release and some sessions restart when idle, or a retired role's session is still open (run it again later).
- The folder of a role marked `"retired": true` in `team.json` runs no session, so it is not prepared. `upgrade-teams.js` removes the plugin's install from it (`claude plugin uninstall ... --scope local`, in that folder, through `plugin-local.js`, which refuses that verb to anybody who types it) and keeps the folder and its records; `versions.js` then no longer lists it. It is never removed while a session is open in that folder or under that role's name, or while the open sessions cannot be listed: that session is named with how to stop it, and the next run removes the install once it is gone. A Remote Control server (`claude remote-control`) or a user unit that still runs in the folder holds it too, even with no session open. A server is found by reading `/proc`, so on macOS one with no session is not seen: end it first. Right before the removal the folder's own marker is read again, and it must name this project and this role; a folder that belongs to another checkout, was renamed, or is named wrongly in the roster is left alone and said once. The folder of a role that is no longer in `team.json` at all is treated like a retired one. A removal that fails is named and makes the exit 1, and the other sessions are still restarted. Until then the folder is listed as `retired`, and counts as a fault only when its version is not the release. Made active again (`team-role.js change <instance> --retired false`), the role is installed and prepared by the next run like any other.
- No session is started or woken from a role folder on a different version than the released one (the newest installed across that team's folders when the release cannot be read; the `versions.js` read compares across the whole host), or with no install: `team-revive.js start` holds that role (`held: ...`), `start.js --launch` says `not started: ...`, and the watchdog's wake of a session that would start a process says `Not woken: ...`, each with the `upgrade-teams.js` command that fixes it. A version that cannot be read holds the start too. A message to a session already live starts nothing and still goes through.
- Whole host by default: both scripts take every local-scope entry of the install record as well as the team lists (`--project` narrows and says so). A folder holding the plugin with no role marker that is a project root (it holds `.delivery/team/team.json`, where the quickstart installs it) is that project's `(project folder)`: read and upgraded like a role folder, with no `prepare-role`. A recorded folder that is neither fails with its path and the `claude plugin uninstall ... --scope local` command that removes that install; one that no longer exists is a stale record, said and not a failure. A role folder records the version it was last prepared with (`prepared_with`); the read fails one prepared with another version than the installed one. The watchdog runs the upgrade by itself when the read fails; under the owner's pause the only session it restarts is one already running and idle on an older version that the plugin's own unit serves (it starts no work).
- Reference and exit codes. The released version, when it can be read, is the reference; a folder ahead of it (a development build) is reported as `ahead of the release (<v>)`, a failure of that folder only. When the release cannot be read the newest install is the reference and the read says so. Pre-release and build suffixes compare on the numeric core; a differing suffix is a different version. `versions.js` exits 0 (every folder on the release), 1 (teams not on one version) or 4 (the teams are on one version and only installs outside any onboarded product remain: a recorded folder that is neither a role folder nor a project folder, listed in its own section with the command the host manager can remove it with if the owner asks; it never refuses a start and never triggers the automatic upgrade). A role folder whose marker cannot be read stays a failure. A folder recorded twice takes its newest entry.
- **The machine held on one version.** `target.json` in the host manager's state directory names a commit and a version that every folder is brought to, down as well as up, and held on until the owner ends it. Only the owner's words write it ([Break glass](#break-glass-break-glassjs)), through the automatic job. A machine can only go back to a version in which the owner can end the hold (`FLOOR` in `lib/version-target.js` is the lowest one; a release that writes a file in a form earlier versions cannot read raises it). A version is gone back to only when its own `FLOOR`, read from the kept commit, is a number not above its own. A release that changes `FLOOR` sets it to that release's number (a test compares it with main). While `FLOOR` is `null` no version can be gone back to: every target file is ignored, and none is set.
  - It counts only while a `go-back` opening of break glass on the chained record, with the owner's words, names the same commit and version and is not closed. Any other file is ignored, and `upgrade-teams.js` and the watchdog's log say so. A file that cannot be read or matched stops every install, up and down, and one line says it; while that lasts no start is refused for its version, since which one is right is not known. With no file everything is as described here without it.
  - While it holds, it is the reference: `versions.js` prints it as `the version the owner went back to`, no session starts from a folder on another version, and a session on any other version, newer or older, restarts when idle. The launcher, the watchdog's job file and the role gate run a folder's install of that version whatever else is installed, so one folder left behind does not keep the other version going. `prepare-role` rewrites these three, so they change in the same upgrade; one that somebody changed by hand is left as it is, and the upgrade's output says so.
  - The marketplace is not refreshed, neither by the watchdog nor by the installs themselves (`claude plugin install` and `update` renew its copy first, so while the machine is held they run with no git transport). An install by `plugin-local.js` or by a setup (`start.js`) does the same, so a folder made meanwhile gets that version too. Its copy is put on the commit, checked again before each install, and never touched when it is a person's own checkout. The installed files are compared with the commit and put right where they differ, since Claude Code reuses a cached version without looking at it. A commit whose version number the folders already have from another commit is refused: it needs a number of its own.
  - The retry delay does not apply: every pass of the watchdog tries what is not level. A folder that fails does not stop the others. Each folder that stays on another version (a failed install, a project held back, a retired role) is named with the sessions open in it.
- **The last version that worked.** From the first pass in which every folder of the machine is level on a version, the watchdog's job keeps a copy of that commit, once its files were compared with the installed ones, in `good.git` in the host manager's state directory, outside the plugin cache: going back to it needs no network. While no version is held, the marketplace's copy is only read for this. `good.json` beside it holds the longest time each version ran without a failure: a failed upgrade, a folder that is not level, or a pass that broke off starts the count again, and time in which the machine slept (more than two hours between two passes) is not counted. Kept are the present version, the newest earlier one that ran for an hour or more, and of the other earlier ones the one that ran longest. The one to go back to is the newest earlier version that ran for an hour or more; when there is none, none is offered.
- Who acts on what. The read is the whole host. `upgrade-teams.js` from a Chief of Staff's session acts on its own project and the products it serves and names the folders of other products as left to that product's own Chief of Staff or the watchdog's host run (exit 3, not 1); from the host manager's session, or outside any role session (the watchdog's run, a terminal), it acts on everything.
- The watchdog's automatic upgrade (`lib/auto-upgrade.js`) keeps one stamp and one lock for the host (in the host manager's state directory), not one per project. The look for a new release is at most hourly; an attempt that needs installs runs at most once an hour, backs off 1 h, 2 h, 4 h, up to 24 h after one that failed for a reason of the host's own (a fault in one project holds that project alone, see below), and stops starting new folders after a 20 minute budget; a second pass or another project's finds the lock or the stamp and says so in one line. When only running sessions are on an older version, or while the next attempt is not due, every pass retries the restart of those whose project is on the release (no refresh, install or prepare), under the owner's pause too, where only a running idle session the plugin's own unit serves is restarted. A failure is one open warning of kind `upgrade` until an attempt succeeds. A run of `upgrade-teams.js` by hand is never throttled.
- **Changes nobody reviewed.** The hourly look compares the main branch of each product with its team's review record, commit by commit, whatever the version says (`lib/release-record.js`): the plugin through the marketplace's clone (its own folder and `.claude-plugin/`), every other product through the clone in a role folder (`product/`; none of its branches or files change; a product with no such clone is named in the job's log). The first look only notes where the branch is. After that, each new commit is settled when the record shows it merged through the gate, or reviewed after its merge. The rest is told once, in one quiet message per product and look to the Delivery Manager (the Chief of Staff in a team without one): the pull request or commit, its files, and the exact next command: `merge-gate.js merged <pr>` where the review passed and only the merge is not on record, else `review.js request`, with `--outside` where the branch is no builder's. Nothing waits for it: no install, build, merge or start; the look itself comes after the installs, without the upgrade lock. One look asks GitHub at most 20 questions and takes at most two minutes, and one message holds at most 15 changes; the message counts the commits left for the next look. When GitHub is not read, changes are named by commit and one line says so; changes that cannot be read are said too, and a look that fails is made again.
- **A release is in.** The first look that finds that team's own folders on the release, or the upgrade that brought them there, tells its Delivery Manager once per release which merged items in it have no deploy on record, with the `evidence.js state <item> deployed` command. Who installed it makes no difference, and a message that could not be written is tried again at the next look.
- **What no upgrade reaches.** An install of the plugin for every project of the user, at project scope, or from another marketplace is changed by no upgrade. `versions.js` and `upgrade-teams.js` list each with the command that removes it, and the hourly look keeps one open warning of kind `install-uncovered` until it is gone.
- **An install made in another way** (`claude plugin update`, `plugin-local.js`) does not prepare the folder. `versions.js` names it, the next automatic attempt prepares it. Until then a session there runs the older version, whenever it began: its brief and settings are that version's. It is not restarted before the folder is prepared, and once after it, when idle.
- Plain setup (`start.js --project <root>`) installs the plugin for each prepared role folder at local scope, as onboarding on the owner's record does, so a role's first turn has the plugin.

### Every project follows its main branch

Owner rule: whoever can update the folders does it, and no update waits for a person who types git. The watchdog's hourly look, under the same host lock and before it refreshes the marketplace, brings every project of the host up to date: each project on the host's team lists or in the install record, a product served by another project's Chief of Staff included. `upgrade-teams.js` run by hand does the same first, for the projects it acts on (not with `--dry-run`).

- **What is updated.** The shared project checkout (the root that holds `team.json`, plans and records), then the `project` checkout in each prepared role folder. A role's checkout is touched only when no session is open for that role and no wake of it runs; when the open sessions cannot be listed, none is. The `product` worktrees are not touched: they carry the builders' own branches.
- **How.** A `git fetch` and a fast-forward of the remote's default branch (as the remote names it now), only when that branch is the one checked out. Never a stash, reset, clean, checkout, commit or force. Whatever the project's git settings say, it is a fast-forward or nothing, and `HEAD` is read again before the update is reported. An uncommitted, deleted, untracked or ignored file that the update touches refuses the whole update; every other local change stays as it is. One limit is git's own: a file that another program writes in the same milliseconds as git's own write, after both checks, can be lost. The most likely stop is a live record (`.delivery/...`) that sits here uncommitted while the same file was committed and pushed from somewhere else; it stops the update even when both have the same content. Compare the two, keep what only this one has, then put the file back as `HEAD` has it, or delete it when `HEAD` has none: the next look goes on.
- **What leaves a checkout as it is,** each said in one line with the reason: local files in the way (named), local commits the remote does not have, another branch or none checked out, a merge, rebase, cherry-pick, revert or bisect under way, a held lock, a remote whose branch was rewritten, a remote that does not answer within its time limit (20 seconds for the first question, a minute for the fetch; no password is ever asked). A folder that is no git checkout, or has no `origin`, is passed over in silence.
- **What is refused before anything is written,** because git could lose work or stop halfway, or because a person should decide: an update that changes a nested repository or submodule (git would delete the folder, with commits that were never pushed); a folder it must write that is not writable; an incoming file that goes through a configured git filter, Git LFS included (somebody pulls that update by hand); a `team.json` that newly sets `permission_mode` to `bypassPermissions` or that is reached through a symbolic link (`upgrade-teams.js` run by a person from a terminal, outside every role session, takes it).
- **An update that stops halfway all the same** (a full disk) is said at once, and at each later look. The files that hold exactly the update's content are named as the update's: put them back as `HEAD` has them (`git checkout -- <file>`, and remove the new ones), and the next look goes on. Any other changed file is named apart, as possibly somebody's work: one edited since, or one that was cut short. Look at it before you change it.
- **Hooks do not run.** The project's git hooks (`post-merge`, whatever `core.hooksPath` names) are switched off for these commands, and so are `merge.autoStash`, automatic gc and submodule updates. A `post-merge` hook that installs packages or imports a database is right for a person who typed `git pull`, and a surprise from a job nobody watches. A project that needs its hook's work after an update runs it itself. The refresh a gate makes before it reads the project follows the same rules, except that it follows whatever branch is checked out.
- **A shared checkout that stays behind** until somebody acts (files in the way, diverged, another branch, refused, interrupted) is an open warning of kind `project-behind` in that project, resolved by the look that finds it up to date. A reason that usually passes by itself (no network, a held lock, work under way, a failed git command) is one from the third look in a row. The watchdog's own warnings of the kinds `project-behind`, `project-held` and `upgrade` are kept in `.delivery/watchdog/warnings.ndjson`, which git ignores, so they are seen on this host only and are never themselves the file in the way.
- **A linked worktree on another branch** than the default one is passed over in silence, and nothing is written in it: its project is the main checkout.
- **A changed `team.json` is applied without a person.** The host remembers the `team.json` each project had at its last full upgrade. When one differs, however the change arrived, the same look runs the upgrade even though every folder is on the release: that project's folders are prepared again from the new manifest, and the install of a role it retires is removed. While the next attempt is not due, a later look does it; an install that a session still open holds is tried again at each look, and no folder is prepared again for it. A role that is new in `team.json` still needs its folder prepared (Staffing, or `start.js`).
- **A fault in one project holds that project and no other.** Whatever goes wrong in what is done for a project (its `team.json`, `hosts.json` or a brief is missing or not valid, its `team.json` names another project's role folders, an install or `prepare-role` fails for one of its folders) is one open warning of kind `project-held` in it. Its sessions are not restarted, at that look or at a pass between two; the other projects are upgraded and restarted; nothing backs off, and every look tries it again, after it has brought in what the remote has. After a failed install the run leaves the project's other folders for the next look, and a project held at the last look is taken last. When the 20 minutes run out, the projects that are done are restarted and the rest is taken up at the next look. When the install fails in every project, an `upgrade` warning says the cause is probably the host. Only the host's own failures (the marketplace, the install record, the host's team list) stop a run and back off. `upgrade-teams.js` by hand goes on past such a project too, exits 1 and names it.
- **`bypassPermissions` waits for a person.** While a project's `team.json` sets it and a role folder was prepared without it, the watchdog and any role session's run leave the project's roles as they are, and none of its roles is started, woken or restarted; a session that one of the plugin's own units keeps up starts in the mode its folder was prepared with. `upgrade-teams.js` run by a person from a terminal, outside every role session, applies it.
- **A role folder last prepared from a worktree** of its project is refused until it is prepared again from the project; the warning gives the command. A second copy of a project on the same host leads to the first one's role folders and is refused: take it off the host's team list.
- **Under the owner's pause** this runs too, as the version upgrade does: it starts and wakes no session and moves no work.

### Making a prepared team smaller

A team whose folders are already prepared can have some of its roles retired, and its own Chief of Staff replaced by another project's (`served_by`). Do it in this order:

1. Every team is on the release first: `versions.js` exits 0.
2. Hand over what the roles hold: their beads (`bd list --assignee <actor>`), work left on a branch, and what the owner told the project's own Chief of Staff that is not recorded yet (`operator.js pending`, in that session). Only that session can record its own words from the owner.
3. Mark the roles, from a shell outside every role session: `team-role.js change <instance> --retired true --project <root>` for each. For the Chief of Staff, write `"retired": true, "served_by": "<the serving project's root>"` on its entry in `.delivery/team/team.json`. Commit it in the project folder and, if it has a remote, push it (`git -C <root> push origin HEAD`): who serves a project is read from the committed file, and the role sessions' own project checkouts get the change from there. From then on nothing starts these roles again.
4. End the sessions of the retired roles. One served by a user unit is ended with `systemctl --user disable --now <unit>` from a shell. One served by a Remote Control server is ended by stopping that server: a server left running holds the folder.
5. `upgrade-teams.js` removes the plugin from the retired roles' folders, and `versions.js` exits 0 again.
6. From the serving Chief of Staff's session: `watchdog.js install --apply --project <root>`, then `team-revive.js start --project <root>`.

What the tools then do:

- Work a retired role still holds, in progress or not started, is told to the Delivery Manager at the watchdog's next pass (`Held by a retired role: ...`), and so is a pull request sent back to it. `watchdog.js pass` says to reassign or release that work, never to start the role; `building.js` says the holder is retired.
- A message kept for a retired role goes to the Delivery Manager (for a retired Delivery Manager, to the Chief of Staff). A message a session sends after the change is not kept, so put what a retired role, or a Chief of Staff whose session is down, needs to know in a note on its bead. One for a Chief of Staff served by another project is put into that project's inbox by the watchdog's pass, naming the product it is from, and that project's watchdog wakes its Chief of Staff with it. Where nobody can be reached the watchdog says `Nobody reads: ...` and keeps the message. `session-address.js <role>` names who answers for a retired role and that session's address, so `session-address.js chief-of-staff` in a served product gives the serving one.
- With Staffing retired nobody on the team changes the roster. When a builder is needed, `watchdog.js pass` gives the shell commands for it.
- The unit of a retired role, if it is still on, starts nothing and is not restarted by systemd.
- The serving Chief of Staff reads the product with `--project <root>` on `team-status.js`, `watchdog.js check`, `watchdog.js pass`, `goal.js show`, `goal.js sheet`, `building.js` and `products.js`, and keeps its owner queue with `owner-queue.js list|add|done --project <root>`. A decision step (`--question q-...`) cites the question that the serving Chief of Staff asked, in its own records. `goal.js ask pause off --project <root>` and `set pause off` resume the product after a stop; every other change of `goal.js` is of the caller's own project and refuses another one.
- Wherever a gate of the product asks for the owner's record (`ready.js`, `reality-check.js` and `evidence.js` with a record, the merge gate, `assumptions.js ack`, the claim and close checks, `prepare-role.js`, `team-role.js set-cap`, a new area on a roadmap), the serving Chief of Staff's record of the owner's words is taken as well as one of the product's own (`lib/gate-context.js` ownerRecord). The serving project is the one the committed `team.json` names, and only its Chief of Staff's records count. Because one owner says yes to both projects there, the record has to say what it is about: `--scope bead:<the item's full id>`, or `--scope label:project:<the product's name>` for a setting of the whole product, beside any label that setting asks for. A refusal says which of the two is missing; record the owner's words again with it. A record that rests on another session's message, and projects that share a prefix or a name are refused. Records that cannot be read are said to be so. When a command cites a record (`ready.js`, `reality-check.js` and `evidence.js` with a record, `assumptions.js ack`) and both stores hold that number, the one that names the item is taken, the product's own or the serving Chief of Staff's; where neither names it, or the serving store cannot be read and the product's own does not, it is refused. Where both name it, it is refused too: record the owner's words again (the same input may be recorded more than once), until the number is in one store only. The command says whose record it took and keeps that on the item (`record_from` in its metadata), so a record made later in the other store never changes what a citation rests on. A citation stored without that mark is read as before it. A record in a row of a story's `## Fences`, `## Impact decisions` or `## Held regressions` table is cited now until the item has seen it: `ready.js --record` keeps the numbers the rows cite on the item (`ready_cited`), so one added later is held to this rule, and the rows of an item made ready before that list was kept are read as stored. A `decommission` row, like a waived check, also needs the owner's words to name the feature. A product's own record that does not verify, or records of its own that cannot be read whole, are never answered from the serving store. An outage drill, an order to stop and `goal.js` keep their own rules.
- In every project, served or not, a record that the owner took back (`operator.js revoke`) or replaced (`--supersedes`), or that rests on such a one, no longer counts wherever a gate reads it, also where it is cited already. The refusal names the later record; when that one says the same thing, cite it instead. An item that was closed before the owner said so stays as it is; a story that has not started yet is judged on the decision as it stands now, also where the spike it rests on is closed. A pause that rests on an order to stop holds until the owner says to go on.
- What the retired Chief of Staff recorded still verifies (`operator.js verify <id>`), because the role stays in `team.json`.

Bringing the project's own Chief of Staff back (`team-role.js change chief-of-staff --retired false`) also takes `served_by` out.

### The project launcher on its own: `--launcher`

```
node <plugin>/scripts/start.js --launcher --project <project> [--force]
```

Rewrites `<project>/.delivery/bin/delivery.js` with this plugin's text, and writes nothing else. It prints
`Rewrote <file>; it runs the delivery plugin at <root> (<version>)`, or `Unchanged: ...` when the file
already holds this text. Run it with the installed plugin's path when the launcher runs an old plugin: a
launcher written from a checkout records that checkout and runs it. A launcher written by this version
passes over a recorded checkout that is older than the installed plugin, so it runs the installed one; a
checkout at or above the installed version, or one whose version cannot be read, still runs.

It rewrites only a launcher that is there and is the plugin's own text, as `--migrate` reads it (this
version's or an earlier one's). It refuses (exit 1, nothing written):

- a project with no launcher: the start pass (a role's start, the watchdog's run) writes it;
- a directory with no `.delivery`;
- a launcher that is not the plugin's own text (edited, written by hand, or a symlink). The reply names
  why. `--force` replaces it with this plugin's text; it is the owner's, and is refused in a role session
  (exit 2).

A role session may run it without `--force`: it writes only the plugin's own text over the plugin's own
text, as the watchdog does at each run.

### Applying part of it: `--migrate --apply`

Run it in your own terminal; it refuses a pipe, a script and a role session (exit 2):

```
node <project>/.delivery/bin/delivery.js start.js --migrate --apply --project <project> [--install <product>]
```

It prints the same report, then offers, in this order: rewrite an out-of-date launcher or job shim; re-prepare a role directory whose settings differ from what `prepare-role.js` writes now; rewrite an out-of-date plugin-written unit or timer; install a unit or timer that is not installed, only for a product you named with `--install <product>` (the name the report prints); then restart an idle session that runs an older plugin (see the restart item below); then replace a stale holder (see the item below). Roles with one difference are shown together and each is confirmed on its own; a role is changed only when you type `y` or `yes` (case and surrounding spaces do not matter; `yes please`, an empty line and end of input apply nothing). There is no `--yes` or `-y`, and no variable answers for you.

- **What the prompt says:** the exact call it will make, the files it rewrites, and what happens to the role's project clone: its origin address is reset to the project's own remote (the prompt shows the current and the new address), and a missing clone is made. A clone whose origin is neither the project's remote nor the local project path has its own remote: the role is left alone and said so.
- **Backups and undo:** `.claude/settings.local.json`, `CLAUDE.local.md` and `.delivery-role.json` are copied to `<file>.bak-<date>` before anything is written (never over an earlier backup: `-2`, `-3`), and their names are printed before the writes begin. If a copy fails, nothing is changed. Every other file the re-prepare changes or removes (the project launcher in `.delivery/bin`, a sidecar, a `.gitignore`, a retired expert's agent file) is kept from the bytes read before. After the step it prints one undo line per file (`cp <backup> <file>`), `rm <file>` or `rm -r <dir>` for what it created, and `git -C <clone> remote set-url origin <old>` for the clone origin.
- **Left alone:** a role directory, its `.claude` directory, its project clone or a file the re-prepare writes that is a symlink, and a clone whose `.git` is not its own directory (a symlink, a gitfile, a worktree or shared `commondir`, a linked config, or a repository git resolves elsewhere), because the repository it points at would be written (the path is named and nothing is written for that role), and a project launcher that is not the plugin's own text. Anything the report calls hand-written or unknown is never offered.
- **Checks around git:** the clone is checked again after you type yes and immediately before the origin is reset, the reset runs against the git and work-tree directories read at that moment, and git runs without `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`, `GIT_EXEC_PATH`, `GIT_TEMPLATE_DIR` and `GIT_CONFIG_*`. The clone is read once more afterwards, and one that changed during the step is reported as not done with no undo line for it. This narrows the window and cannot close it: a process that can already write into the role directory can swap the clone in the instant between the last check and git starting, and it would have the owner's access to that repository anyway.
- **Restarting a session on an older plugin:** each idle one is shown with the line the start pass's own restart prints for it in a dry run (`would restart: systemctl --user restart <unit>`, or stop its Remote Control server and start it again reattaching the same link), and restarted on a typed yes by that same pass for that session alone: no other session is restarted, no missing role is started, and no roster entry or Staffing note is written (the restart's own ledger rows and log are, as for any restart). The plan is read again after your yes, and once more inside the start pass under its start lock: a session another pass restarted onto the installed plugin meanwhile, or that is now held or skipped, is not restarted. A restart has no undo: the old session ends and a new one starts on the installed plugin. A busy session is listed and left (run the command again when it is idle); one the start pass would hold or skip (it was already restarted onto this version, a unit you wrote serves it, no Remote Control id is recorded) is not offered, with its reason. The result line comes from the pass: `restarted (pid, log)`, `restarted through <unit>`, or `not done` with why, including a unit that was restarted and then did not stay up, and a session that was stopped but whose new one did not start (named as changed in part). A busy session that never registered is named, with how it is restarted (you end it, then run `start.js --launch`); an idle one is a stale holder, offered below.
- **Replacing a stale holder:** an idle session that is not live on the roster (see "A stale holder does not keep a role's place"), on the installed plugin or an older one, registered or not, is shown with the start pass's dry-run line for it and the warning `Messages sent to <instance> that it has not read yet are lost when it is replaced; the new session starts without them.`, then asked as `Replace <instance>? [y/N]`. Only `y` or `yes` replaces it; an empty line, `yes please` or anything else leaves it running. After your yes the sessions and the roster are read again, and a session that is busy now, live on the roster again, or no longer the only open one is not replaced. The replace is the start pass's restart of that session alone (through the plugin's own unit when one serves it), with no undo; one the pass would hold or skip is not offered, with its reason.
- **Launcher, job shim, units and timers:** each is rewritten (or, with `--install`, installed) on a typed yes by the plugin's own writer, the fix command the report names (`watchdog.js install --apply`, `host-manager.js install-role`, `host-manager.js install`; the launcher by the code behind a re-prepare); the prompt shows the command. One command that fixes several rows, such as the watchdog timer and its job shim, is asked once. Each file it writes is first kept as `<file>.bak-<date>` and an undo line is printed for it. The writer enables and starts what it writes, so a unit that was installed and not enabled, or not running, before is disabled or stopped again after. Every fix command also rewrites the project launcher when its text differs, so the launcher is kept and named in that step too, even after a no to the launcher's own step; a launcher that is not the plugin's own text stops the step. A job shim is not offered while its timer is not installed: only the timer runs it, the report lists it as `not used`, and installing the timer rewrites it. A file that is a symlink, now or after your yes, is left alone.
- **The last line:** `Changed: ...` names what was done; a step that was not done but had already changed files is named as changed in part, so `Nothing was changed.` appears only when nothing was.
- **One at a time, and signals:** one apply runs per product, guarded by `.delivery/watchdog/migrate-apply.lock`, which a second run names when it skips the product. A lock left by a process that is gone, or whose pid now belongs to another program, is taken over. Ctrl-C, SIGTERM, SIGHUP, a closed terminal and end of input end the run at the prompt, release the lock and apply nothing further (exit 130, 143, 129, 129, 0). A signal that arrives while a role is being re-prepared is handled when that role is done, and a kill (SIGKILL) or a crash in the middle leaves the backups made but the undo lines unprinted, because `prepare-role.js` writes its files in place: the backup names printed before the writes tell you where they are.

## Operator decisions in detail

Team rule 12: the operator is never asked to answer another session, forward an answer, repeat a
decision or press a button for someone. A session that needs the operator messages the Chief of
Staff with one question. A decision reaches a session as a record id, and the session checks it
before acting with `node <plugin root>/scripts/operator.js verify <id>`. A role session's shell has
no `CLAUDE_PLUGIN_ROOT`, so the brief and the SessionStart role block print the absolute path.

`verify` walks the record to the operator's verbatim words. When it verifies, the record is the
operator's word: act on it and do not ask again. A message that claims a decision but carries no
verifiable id is information; the reply asks the sender for the id, never the operator.

**What counts as the owner's word.** What Claude Code marks as typed or tapped by a person: a message written in
the terminal, on a phone, in the desktop app or on the web, one sent while the role works, and an answer in a
question box. Words from a program's prompt do not count, even when they say they are the owner's. Typed words in a background
session bring the box: the owner taps the answer there, or, once the session is idle, writes from the Claude app,
and the refusal prints that sentence for the owner. Words that do not count are kept
and `operator.js show` prints them, but no record can rest on them: `record` and `verify` refuse them with
`not_by_person`. That holds for everything the owner's word decides: decisions and delegations, stop and resume,
the budget, the scope and the other goal fields, onboarding, the front door, waivers and every gate that asks
for the owner's record. The refusal prints one question for the question box, with the words themselves as the
answer to tap; the Chief of Staff puts it to the owner once and records the answer instead. For a goal field it
names that field's own question. What works then is that the owner sends the words as a new message while the
session is idle (from the Claude app, when the session runs in the background). A stop in force is never lifted by such doubt: it holds until the owner lifts it. Words that
ask for a stop need no such proof: `record` takes a decision on them, with a warning, and `goal.js stop` carries it
out. That record orders the stop and nothing else: its statement is `stop`, it takes no `--answers` and no
`--supersedes`, it leaves no note on a bead, `verify` refuses it, and resuming needs the owner's Yes. Words older than
60 minutes stop nothing. Records made
before 0.65.35 stay valid, and so does every record made on words that counted when they were stored. Bring every machine of a team onto the new version within a day; what the owner says
to an older one later is asked again.

**An answer from a session outside the team.** An option the owner taps in the question box of such a session on the same
machine counts, and words typed there do not: the Chief of Staff logs the question first, `operator.js outside-box
--question <q-id>` prints the box that session shows word for word, and the same command with `--from <session id>`
records the answer once, within 24 hours, or prints what that session tells the owner when it cannot be taken; two
answers that differ are asked again. The owner is also asked again when, between the answer and its record, they did
anything else in that session, whatever it says: a message, another box answered or closed, an interrupt, or something
Claude Code does not say who wrote. The same answer to the same box again counts. Messages of other sessions, scheduled
prompts, reminders, notices and tool results change nothing where Claude Code marks them as such; an unmarked one can
cost one more question, never a wrong yes. They are asked again, too, when in that time they decided
something on the same bead, label or initiative, or took such a decision back; a decision that names only the
initiative is not read as one about each of its items. For a record made on another machine only what is stored is
checked. Where Claude Code has removed the session's file, the record counts only in the copy of the project that
checked the file when it recorded the answer; in any other copy on that machine the owner is asked again.

**Test inputs.** During a check the Reality Checker never asks the operator for an input; it types a
test input into the role session, one that opens with the fixed marker `[reality-check test input]`
(after any leading whitespace; quoted elsewhere in a message it changes nothing). In a message from
another session, the sender's own words are what must open with it, not the harness's wrapper around
them. The same holds for
an answer in a question box and for an answer another provider's writer hands in. Capture keeps such
an input apart (source `test`), whatever the session stamped on it. A record made from it, or from
another test record, carries `test: true`, set when it is written, never chosen. `operator.js
verify` prints `NOT VERIFIED <id>: test_input: ...` and exits 1 for the test input and every record
that reaches it. An input id verifies only when it is the operator's own (source `human`, given by a person); a message
from another session, a tool's prompt or an input of unknown origin is refused with `not_human`. A
record verifies only when its kind carries the operator's word (a decision, delegation, revocation,
ratification or answer); an ack, question, withdrawal or rehost is a valid record that says nothing the
operator decided, so `verify` refuses it with `not_operator_word` and `show` still calls it valid. A test record may lean only on test records, so it never revokes, supersedes or
answers an operator decision (`test_scope`); the operator's own later input can still revoke a test
record. `operator.js pending` lists test inputs and test records (delegations, inferred answers) under
their own headings, apart from the operator's, so nothing waits on them, the team status
does not count them, and an ack of a test input never clears a delegation awaiting the operator's
glance. `find` leaves test records out unless `--all`; `find --all`, `show` and the acknowledged list of
`pending --all` mark them `[test]`. The question
ledger holds no test record, because a test record cannot answer a question.

**The loop**, one command per input, in the same turn (`/delivery:decision` has the steps):
see it (`operator.js pending`), record or acknowledge it, carry the record id with `SendMessage`.
Every operator input in the Chief of Staff's session (and the Product Manager's) gets a record or
an ack. Each input is captured once, by the identity of its transcript record: resuming a session
copies its earlier messages into the new transcript with the same record id but a new prompt id, and
those copies are not captured again, while an input typed after the resume is. An input left without a record or ack is the Chief of Staff's to catch: nothing reminds it. A short answer such as "yes", "B" or "No." is
quoted whole and recorded with `--answers q-<instance>-N`. `verify` checks that the input came
after the question and does not answer another question, and prints the question beside the
answer; whether the reply really answers it is still the Chief of Staff's claim, shown for a
reader to judge. Prompts typed before a session became the role are stored and citable but
marked `pre_role`; they never count as pending.

**Answering on the operator's behalf.** Before asking, the Chief of Staff searches with
`operator.js find`. A record that settles the question: `operator.js answer --confidence settled`.
A reversible, low-stakes step that extends a recorded decision: `--confidence inferred --rationale
'...'`, listed in the next briefing for ratification. Money, security, irreversible changes and new
scope always go to the operator, once, in the briefing, logged with `operator.js ask`.
Each question, and each briefing item, starts with the product it belongs to (team.json `project`):
`ask` prints the line to put to the owner with that prefix, and `pending` lists open questions with it.

**A question waits without holding the session.** An open question box ends only when the owner answers, and until then
its session reads no message from anyone. So the role gate lets the Chief of Staff open one only when the owner wrote or
tapped in that session in the last 10 minutes; a message from another session, the watchdog, a schedule or a program is
not the owner's. Where that cannot be told, the box opens. Otherwise the refusal names one command, `operator.js put`: it
logs the question and prints one message for the owner's phone, sent once with `PushNotification` (Claude Code delivers
it only while Remote Control is connected and "Push when Claude decides" is on). When the owner next writes, the
Chief of Staff answers that message first. Then it offers the box `pending` prints: the questions already put to the owner,
up to four, oldest first. An answered or withdrawn question is not in it, nor one logged only for the briefing. A box the
owner dismisses, or answers with "not now", is not offered again in that conversation; the question stays listed and comes
back with the next briefing, or when the owner asks. `pending` names every question the box leaves out. Questions with the
same words are put one after the other.
`pending` also says since when each question waits and whether it was put to the owner. A role reads the same in a project
served by another project's Chief of Staff. The role gate opens a box
only when each question in it has the words of an open logged question; the refusal prints the command that logs them, and
the same box then opens; if that command fails, the question is asked in words in the chat. The boxes about a stop and of
break glass need no log, and a box opens where the records cannot be read.
A tap on the box of one question is refused as the answer to another. Where the box had words that were never logged, with or
without `--answers`, `record` says so and keeps the decision, `verify` shows what was logged and what the owner saw, and no
gate counts it as the owner's yes; a delegation is refused.
The upgrade prepares every role folder again, which adds the hook. If the owner leaves while a box is open, it still
holds the session.

**A typed answer is read before it counts.** Of words typed in the chat, the part the record quotes is read. A no authorises and
ratifies nothing, and neither does a question in answer to a logged question, which stays open; `record` says so at once.
Where the words only begin with a "no" or a "not", `record` tells the role to read them. Words that say what not
to do may lower the cap on builders; they raise no cap and open no new area. An order to stop, taking back a
decision and the record of the no itself work as before.

**A tapped answer is read in full before it counts.** The input keeps the option, the words the owner added to it, and
whether the box closed by itself. An answer with added words, or from a box that closed by itself, authorises nothing alone:
`pending` and `record` say to ask again with those words written into the question. A question logged with `--approves` names
the options that say yes; a record authorises something only on one of those, tapped in the box with that question's words, or
on a plain typed yes ("yes", "ok", "go ahead", "yes, go for it", with nothing added) where the one option that approves is also
the only one that begins with Yes, unless another option has the words typed ("Go on"). Of the options Yes and No,
Yes approves without the flag. `ask` and `put` need `--approves` for a question about an item,
unless its options are Yes and No. Other words typed in place of an option are recorded, and `record` says at once that they
are not the yes yet: the question stays open, and is asked again with those words in it. For a question logged without
`--approves`, `record` says to read the answer, and a plain no authorises nothing. An order to stop authorises only the stop. `ratify` takes an option that approves (Yes,
where the question names none) in the box of a logged question about the same item. A record that cites a tap is linked to the
logged question the box showed, also without `--answers`, and may name only the items that question names, in its scope or its
words. One tap decides one thing: a second record on it may name only what the first record or the question names, or
replaces the first with `--supersedes`. An order to stop and the taking back of a decision need none of this. Records made before are read as they were.

**Enforcement.**
- Only the Chief of Staff and the Product Manager may use `AskUserQuestion`, `PushNotification` and `SendUserFile`; the Chief of Staff's question boxes open only while the owner is there.
- Nothing reminds them when a turn leaves an operator input unrecorded or asks the operator to relay (including "approve the permission prompt in X"); a role may ask the judge (`judge.js`) about a message, and its answer is advice.
- Every role, the unrestricted builder included, runs tests only through the sealed runner (a rule the role keeps; nothing refuses a direct `node --test`, or a test file run with node), because a suite run that way leaves its fixtures in the host's shared /tmp. The sealed form is `node <plugin>/scripts/testing/run-tests.js -- '<command>'`: after `--` the runner runs any command (one word is a shell line as written, several are quoted one by one) through the shell in the current directory, in the same seal with the same caps, inode guard, signal handling and cleanup, and the same unsealed fallback; only `--clock <iso>` goes before `--`. So any product's test command runs sealed, `node --test` included. `run-tests.js` without `--` runs delivery's own suite (`DELIVERY_TEST_FILES` picks files). That suite is given only the environment variables the runner names (`PATH`, `HOME`, the language, the time zone and a few more), so a variable that one machine sets and GitHub's does not cannot change its result; a command after `--` keeps its environment without the role's variables. A run of delivery's own suite with a failure ends with `# failing tests (n):` and one `# not ok - <name> (<file>:<line>)` line per failing top-level test (a failing subtest is named through the top-level test that holds it), so a capture cut short still names what failed; a caller's own `--test-reporter` turns that summary off. Its standard output is TAP whenever it is not a terminal (a pipe or a file), and node's spec reporter on a terminal. A command that holds a single quote goes in a script file, run as `-- 'sh <file>'`. A sealed run started from a directory under the host's /tmp (a review clone, a CI workspace) binds that directory, and the plugin when it lives there, back over the private /tmp, so the checkout stays visible and the rest of the host's /tmp stays hidden; `seal-check.js` proves it in a fresh seal.
- **Tests and the clock.** `run-tests.js --clock <iso>` moves the clock of every node process in the run to that instant (`scripts/testing/fake-clock.js`); a clock outside node, such as `git`'s commit times or a process start time read from the kernel, does not move. CI, and a builder's run before a push, run the whole suite a second time, from an installed copy with the clock 45 days ahead, and the merge gate refuses a pull request while that run, like any check, is red. In the normal suite, `scripts/testing/clock-guard.test.js` is a first line on the builder's machine: it picks the test files that call the calendar getters, cut a month or day key from a date, name a month boundary, read a clock the fake one cannot move (the kernel's boot or process start times), or carry a line `// clock-sensitive` (for a test whose dependence sits in the code it calls), runs them under that 45-day shift and under the last half minute of a year, and fails naming each test that breaks. A file that depends on the date some other way is not picked, so CI's month-ahead run of the whole suite stays the backstop.
- The team leaves no files in the host's temporary directory: a role writes under its own `scratch/`, or beside the file in its worktree (a rule; nothing refuses a write to /tmp).
- Every watchdog run (`watchdog.js run`, the host job) first sweeps the test runs' leftovers from the host's /tmp with `scripts/testing/sweep.js`, and logs what it removed. Nothing is chosen by its name: a test run that is not sealed records the directory it makes, when it makes it, in `$XDG_STATE_HOME/delivery/tmp-created.ndjson` (under `~/.local/state` by default), and forgets it once it has removed it. The sweep removes only a recorded path directly in `/tmp` (whatever TMPDIR says) that is a real directory owned by the user running it, whose recording process is gone, with nothing changed inside for an hour; nothing else is ever touched. Run it by hand with `node scripts/testing/sweep.js [--dry-run] [--min-age <minutes>] [--json]`.
- No role writes the operator store (`.git/delivery-operator/`, in the project and in a role's clone) or the legacy `.delivery/operator/` by hand, or pushes its branch: a rule, and nothing refuses it; `operator.js` verifies the chain when it reads. Workers with unrestricted Bash can record or acknowledge only inputs their own session captured; the check is cooperative (it compares a session id the session's own Bash can rewrite).
- **Owner-approved permission rules.** A role's `team.json` entry may carry `"permissions": [{ "allow": "<permission rule>", "record": "<dec- or ans- record id>" }]`, for example `{ "allow": "Bash(gh pr close:*)", "record": "dec-chief-of-staff-000309" }` on the builder entry. No role edits a role's settings file (a rule; nothing refuses it), so this is the one way a rule the owner approved reaches it. `prepare-role` writes each rule into `permissions.allow` of every instance of that role only while its record verifies, rests on the owner's own captured words, and is scoped to that role and that command: the record's scope carries the label `permission:<role>=<command>`, the command as the rule names it without `Bash(`, `)` or the trailing `:*` (for the example, `operator.js record ... --scope 'label:permission:builder=gh pr close'`; the operator store refuses a `*` in any scope entry, so the rule itself cannot be the label). The scope is written by the recording agent, so the command must also appear in the record's verified quote of the owner's words, and that quote must carry no negation (`never let builders run gh pr close` approves nothing); the rest of the captured input does not count. A verified record without that label, or whose quote does not name the command or negates it, authorises nothing. A rule must name one specific command, `Bash(<command> <subcommand>:*)` or an exact command. These are refused by the manifest and by prepare-role: a bare tool (`Bash`, `Write`); a wildcard (`Bash(*)`, `mcp__*`); a whole program (`Bash(git:*)`); shell operators, quotes, commas or `=`; a path as the program; a shell, interpreter or wrapper as the first word (`bash`, `sh`, `env`, `sudo`, `xargs`, `node`, `python3`, a versioned one such as `python3.12`, `pwsh`, `tmux`, `screen`, `systemd-run`, `uvx`, `tsx`, `ts-node`, `yarn` and the like, which would run anything); a subcommand that runs another program or a script (`npm`/`pnpm` `exec`, `run`, `dlx`, `x`, `test`, `start`; `uv run`, `pipx run`, `cargo run`, `go run`; `git config`, `git submodule`, `git bisect`; `gh extension`, `gh alias`); a flag as the second word (`Bash(rm -rf:*)`); and a command the role settings deny natively (`git push`, `rm`, `curl`, `wget`, `sudo`, `gh pr merge`), however it is spaced. A rule whose record does not verify, is out of scope, or cites none, is not written, and prepare-role's output names it with the reason. The rules it wrote are listed in `.claude/.delivery-managed-allow.json`, so a rule whose record stops verifying, or that leaves the manifest, is taken out on the next run (even when the role's lane cannot be loaded or the records cannot be read), and an allow rule the user wrote is never touched. The manifest refuses an entry without an `allow` string and a `dec-`/`ans-` record id. Re-run `prepare-role` for each instance after changing it.
- `prepare-role` pre-allows each manager lane's own commands in `settings.local.json`, so a session does not stop on a prompt only the operator can clear. It also writes the team's permission mode (`team.json` `permission_mode`, auto when unset) as the role's `permissions.defaultMode`, so a session started any way (the owner's Claude app through Remote Control, a typed start command, a fresh wake) never comes up in manual-approve mode; an owner who sets `default` gets it. The allow rules name the plugin's path on the day the role was prepared, so after a plugin update they stop matching: `prepare-role` drops allow rules that name another version's `plugins/cache/<marketplace>/delivery/<version>/` path each time it rewrites the settings, and re-preparing writes the current ones. Nothing else approves them in the meantime.

**Artifacts**, in the `operator/` directory of the private operator store:
`inputs/<host>/<YYYY-MM>.ndjson` (one hash-chained entry per operator prompt, from the session
transcript), `records/<instance>.ndjson` (decisions, delegations, answers, acks, questions,
ratifications; written only by `operator.js`), and `LEDGER.md` (the question ledger). `cursors/`
(recorded heads, transcript cursors, per-session role boundaries) and `quarantine/` are local and
never published.

**Where they live and how they travel.**
- The store is a private git repository at `<git-common-dir>/delivery-operator/`: `.git/delivery-operator/`
  in a normal clone, the main repository's `.git` for a linked worktree. Every role uses the store of
  its marker's `project_root`, so the roles of one checkout share it and other clones have their own.
- It is inside `.git`, so it is outside your index and working tree: `git status`, `git clean -fdx`,
  `git stash -u`, `git reset --hard`, `git checkout .`, `git pull` (with `pull.rebase` or not) and
  your own commits never touch it, whatever state the checkout is in (detached, no upstream, mid-merge
  or mid-rebase, shallow). In your checkout the plugin only reads `git rev-parse --git-common-dir`
  and `git config --get remote.origin.url`. You never pull for operator records.
- Its `origin` is your project's `origin`; the records travel on that remote's `delivery-operator`
  branch, which carries operator files only. Repository branch rules must allow pushes to
  `delivery-operator`. A session publishes only with push access to the project remote (cloud and
  SSH sessions included); otherwise its records stay committed in its store and show as unpublished.
- `operator.js publish` (after every write) commits the store's new lines, fetches the branch,
  merges it, and pushes, retrying a rejected push up to five times. What is checked:
  - **Before a commit**, every chain file whose complete lines changed must start with its committed
    copy, and the changed chains must verify (hash chain, id sequence, text hashes).
  - **On every merge** (publish and refresh), every chain on either side must reach the result whole
    (no deletion, shortening or rewrite), and two copies that grew differently are a fork.
  - **The owner rule:** a chain this store writes may be behind on the remote, never ahead or
    different. Owned are this host's `inputs/<host>/` chains, a records chain whose last line here was
    written from this host, and any records chain to which the remote adds lines claiming to come from
    this host. A remote extension of an owned chain is a fork, refused (`refresh` exits 1; `problems`
    and `pending` list it, naming the rehost record when one is involved), with two exceptions:
    - a valid rehost moved the instance to another host, and that destination is where the
      **committed** `.delivery/team/team.json` (the project's HEAD; an uncommitted edit does not count)
      places the instance, or the rehost is already in this store's copy. So a second writer that
      records a rehost is not merged silently: move an instance by committing the manifest change, then
      running `operator.js rehost` from the new host;
    - the store is new and does not hold or write that chain yet: a fresh clone adopts its host's
      published chains (a new store with no HEAD fetches once before its first capture for that reason).
  - **Before every push**, whatever reached the store (operator.js, a merge, or a commit made by hand
    in the store), every chain that differs from the fetched remote copy must still start with it, and
    must verify as committed.
  A refusal pushes nothing and names the command that fixes it. `operator.js refresh` is the fetch and
  merge alone. A chain has one writer by design (per host, per instance); the owner rule is what makes
  a second writer show up as a fork instead of being merged.
- Network calls are bounded: each fetch or push at most 15 s (`DELIVERY_GIT_TIMEOUT_MS`), and one
  publish's network work at most 30 s (`DELIVERY_PUBLISH_BUDGET_MS`). That budget does not include
  waiting for the store lock (up to 60 s while another command on this host holds it) or the
  command's own refresh before it. When a fetch or push times out or cannot reach the remote, the
  store remembers it for 60 s, across processes: a write against an unreachable remote takes 10-15 s
  the first time and returns at once (saying it is unpublished) for the next minute; reads that
  refresh do the same. A refusal (permission, branch rule) is not remembered that way.
- With no remote the store is local only (`publish` says "no remote"). A project directory outside git
  keeps the records in `<project>/.delivery/operator/`; records an earlier version left there are
  copied into the store once.
- **Cooperative trust, specifically.** Anyone with push access to the project remote, or a session
  with unrestricted Bash on a host, can do things these checks only make visible, or not even that:
  - pre-seed the chains of a host that has no store yet; the new store adopts them as its own;
  - write records citing human inputs they typed themselves: they verify and are indistinguishable;
  - push one line into a foreign chain that claims a host: that host's owner rule then refuses every
    merge, so it cannot publish until the chain is set aside with `operator.js quarantine
    --adopt-remote` (after review) or the remote branch is repaired by hand;
  - commit a correctly hashed line in a host's own store, which that host then publishes.
  And a re-clone whose first fetch fails (offline) starts this host's inputs chain over, which is a
  fork against the published one: recover with `operator.js quarantine --file inputs/<host>/<YYYY-MM>.ndjson`
  on that host (the published chain is taken); the inputs captured meanwhile are in the quarantined
  copy and come back on the next capture, because capture re-reads the session transcript (or run
  `operator.js sync`).
- **Deleting or re-cloning the project checkout deletes its store**, and with it every entry not yet
  published (and, without a remote, everything). Before deleting a clone, run `operator.js publish`
  and check that `/delivery:team` (team-status) shows `Operator entries unpublished: 0`. team-status
  warns when entries have been unpublished for more than 24 hours, and `operator.js problems` lists
  unpublished entries as a warning. Published entries come back: a new clone's store takes them from
  the remote. Inspect a store with `git -C .git/delivery-operator log --stat`.

Delegations, ratification, revocation and chain repair: [operator-reference.md](operator-reference.md).

**Migrating a Vault-style team.** If your own agent rules say nothing from outside a session
passes as the owner's word, replace that sentence with the record rule above: a decision that
`operator.js verify` accepts counts in full. A rule that refuses every relayed decision, with no
trusted way for one to travel, is exactly what made the operator a relay.

## Using it with superpowers

[superpowers](https://github.com/obra/superpowers) chains `brainstorming` → `writing-plans` →
`subagent-driven-development`. This pipeline replaces `brainstorming` with research,
evidence-graded personas, simulation, MVP staging, design, architecture and adversarial review,
then hands over with `/delivery:sprint --runner superpowers`:

- **Mode A, spec handoff (recommended)** writes `docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md`, the path `writing-plans` reads; superpowers writes and runs its own plan.
- **Mode B, plan handoff** writes `docs/superpowers/plans/YYYY-MM-DD-<feature>.md` in superpowers' exact format, skipping its planning step. It is a second planning pass, not a reformat.

Mode A is the default because superpowers' plan format is tuned to its own executor and would
drift silently if mirrored here. The full conversion rules are in
`skills/sprint/references/runners.md`. Either way, `/delivery:sprint-review` re-verifies the result
independently and `/delivery:realign` folds what it taught into the plan.

## The five ideas doing the real work

1. **Adversarial review is a mechanism, not a phase.** `/delivery:challenge` runs a lens-diverse panel against any artifact, always including the `feature-critic`, the only reviewer with no stake in the artifact moving forward. Reviewers run in parallel and cannot see each other. Findings are written to `.delivery/reviews/` with a status and leave the list only by being fixed or rejected with a reason.
2. **Personas are graded by evidence, and simulation is labelled synthetic.** Every persona is `observed`, `reported` or `assumed`; simulated interviews and journeys are hypothesis generators and say so at the top. Grades propagate, so MVP staging states how much of itself rests on invented people.
3. **Prioritisation is two-pass.** A value-only pass in the PRD's MVP staging, then cost reconciliation inside `/delivery:roadmap` once architecture reveals real cost, looking for inversions: MVP items far costlier than assumed, deferred items now nearly free.
4. **A stage must serve somebody completely.** An MVP stage lets at least one persona finish a journey and get value; a stage serving nobody end to end is a milestone, not a release.
5. **Review is independent of the builder.** The review re-checks criteria against the code as it now exists and walks personas through the real implementation. Where the builder's report and the code disagree, the code wins and the discrepancy is a finding.

## All skills

| Skill | Stage | Purpose |
| :-- | :-- | :-- |
| `/delivery:brief` | DEFINE | Problem, users, cost of the status quo; frame or assess mode; the owner's lens and what must survive (at most three questions), one proposition, gates first |
| `/delivery:research` | DEFINE (optional) | Prior art, domain constraints, technical landscape, cited |
| `/delivery:personas` | DEFINE (optional) | 3–5 behavioral personas, evidence-graded |
| `/delivery:simulate` | DEFINE (optional) | `--interview`: needs and objections; `--journey`: ranked friction map |
| `/delivery:prd` | DEFINE | Scenarios, falsifiable criteria, NFRs as numbers, the one-breath test (cuts as proposed non-goals), then MVP staging (`--stage`) with the leftover test, and the storyboard the owner approves in quoted words |
| `/delivery:design` | DEFINE (optional) | Seed → tokens, component states, computed contrast |
| `/delivery:architecture` | DEFINE | Real-codebase design, alternatives, spikes, migration |
| `/delivery:roadmap` | CONTRACT | Risk-first sequencing, critical path, cut lists, cost inversions; stops until the storyboard is approved |
| `/delivery:stories` | CONTRACT | Vertical slices carrying full context and acceptance criteria |
| `/delivery:materialise` | NAVIGATE | Roadmap, stories and spikes → beads; denylist |
| `/delivery:sprint` | NAVIGATE | Scope package with stop conditions; `--runner` for an external runner |
| `/delivery:sprint-review` | NAVIGATE | Independent acceptance verdict and calibration |
| `/delivery:realign` | NAVIGATE | Update assumptions, estimates, staging and roadmap |
| `/delivery:challenge` | any gate | Adversarial panel against any artifact |
| `/delivery:status` | any time | Gates, open findings, drift, evidence grounding |
| `/delivery:help` | any time | What a part of this plugin is, whether what you see is normal, and the one thing to do next; read only |
| `/delivery:start`, `/delivery:team`, `/delivery:decision` | team | Start a team; status and join; the operator-decision loop |
| `/delivery:map` | any time | The feature map: what the product ships (derived and declared features) and the blast radius of a story, files or a commit range from the feature's side, with file:line evidence, hubs and blind spots; and the capabilities the team lists, with which of them a change touches (`scripts/map.js`) |
| `/delivery:catalogue` | any time | Review the whole feature catalogue to decide what is still worth keeping: what each feature shares, features tied by name, when it was added and last changed; features with no link found come first. Links come from text patterns; nothing is retired |
| `/delivery:amplifier` | any time | On a machine with Microsoft Amplifier: hand a host problem (work-tracker, its Dolt server, services) to one `amplifier run` call first; every session there starts with a one-line reminder, and `start.js --check` shows Amplifier and the work-tracker's doctor |

Kept for one version as aliases: `/delivery:interview` (now `simulate --interview`),
`/delivery:handoff` (now `sprint --runner`), `/delivery:prioritize` (now `prd --stage`),
`/delivery:join` (now `team join`) and `/delivery:glossary` (removed: every skill keeps
`.delivery/glossary.md`, see the Language section of `references/conventions.md`).

## Artifacts

All under `.delivery/`, hidden and tracked in git, all markdown:

```
initiatives/<slug>/
  brief.md   research.md   prd.md   prioritization.md   design-system.md
  architecture.md   roadmap.md   notes.md
glossary.md   personas/    interviews/    simulations/
decisions/ADR-NNN-*.md      stories/<slug>-<nn>-*.md
reviews/<slug>-<artifact>-<nn>.md  sprints/<n>-<slug>.md, <n>-<slug>-review.md, <n>-realign.md
invocations/<session_id>.ndjson   (only with DELIVERY_LEDGER=1)
```

Every planning document lives under `.delivery/initiatives/<slug>/`, one directory per
initiative, so independent initiatives can be planned in separate branches without colliding on
one shared `prd.md` (`ADR-004`). Glossary, personas, interviews, simulations, ADRs and
invocations stay project-wide. Every skill resolves where `.delivery/` lives and which initiative
applies the same way, before touching anything: the rules are in `references/conventions.md`.
In a monorepo or marketplace this puts each component's artifacts beside it
(`plugins/<name>/.delivery/`), and the skills stop and ask rather than guess.

Requirement IDs (`FR-n`, `NFR-n`) assigned in the PRD thread through staging, architecture,
roadmap, stories and tests; `/delivery:status` walks that chain to find requirements no story
covers and documents that have drifted apart.

## Adapting it

Almost everything is markdown. Edit `agents/*.md` to change a lens's stance, `templates/*.md` to
change what an artifact must contain, or `references/conventions.md` to change a rule every skill
shares. To relocate `.delivery/` for a project, state the path in that project's
`CLAUDE.md`/`AGENTS.md`.

The invocation ledger is opt-in: set `DELIVERY_LEDGER=1` in the environment of the sessions you
want recorded (for a role, in the `env` block of its `.claude/settings.local.json`, which
`prepare-role` keeps on rerun). A hook then appends real tool-call events to
`.delivery/invocations/<session_id>.ndjson`, and `/delivery:status` reports each artifact as
invoked, not invoked or untraceable. Without it nothing is recorded and status says the ledger is
off. Why: `ADR-001-hook-based-invocation-provenance.md` in the plugin's own `.delivery/decisions/`
in the source repository.

## Why this exists

Persona libraries ([wshobson/agents](https://github.com/wshobson/agents),
[VoltAgent](https://github.com/VoltAgent/awesome-claude-code-subagents)) give you a
`product-manager` agent but no pipeline: nothing connects one role's output to the next role's
input. Method frameworks ([BMAD-METHOD](https://github.com/bmad-code-org/BMAD-METHOD)) give you the
pipeline but arrive as a CLI installer that writes into your project, with a module ecosystem you
mostly won't use. Neither models the customer, and neither closes the loop by checking whether
what shipped was any good.

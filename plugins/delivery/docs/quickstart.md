# Start a shipping team: the manual way

> **The quick way is `/delivery:start`.** Run it in an ordinary Claude Code session, outside any role directory. Already have a team? Ask its Chief of Staff in chat to onboard the next product: it records your words and runs `start.js --owner-record` for you (manifest, beads, role folders, the plugin installed per folder, no second Chief of Staff, no session started), so you type nothing at a terminal. It checks the prerequisites, asks a few questions and runs `scripts/start.js`, which does steps 1 to 3 below for you. With `--launch` it also starts each role on this machine (step 4), and with `--keep-alive` it installs the watchdog that wakes a stopped session. This page shows what it runs, with real output, and how to do each step by hand.

This guide starts a small shipping team on one machine: a Chief of Staff, a Product Manager, a Delivery Manager and one builder. Each runs as its own Claude Code session in its own directory. You talk to the Chief of Staff for decisions and logistics, and with the Product Manager about product vision; the other sessions send their questions to the Chief of Staff.

Words used below:

- **Role session:** a Claude Code session started in a directory prepared for one role.
- **Beads:** work items in the `bd` issue tracker. The team plans, claims and closes work as beads.
- **Lane:** the files a role may edit and the commands it may run. Two things refuse: the native permission rules prepare-role writes, and the role gate, the hook in each role folder's own settings (merges, pushes to the product's default branch, story closes, and claims of a bead that is held or live with another session). The rest is each role's own rule. The plugin registers no hook that judges your own sessions.
- **Record id:** the id of one recorded operator decision or answer, such as `dec-chief-of-staff-000004`. Any session can check it with `operator.js verify`.
- **Steward:** the role on a host that looks after the project checkout (with the watchdog job installed it follows its main branch by itself) and (re)starts role sessions there. On the host where you run `start.js --launch`, the launch starts the roles; on other hosts, run it there.

The planning pipeline (`/delivery:brief` and the rest) works on its own without any of this. See [Which skill do I run when?](../README.md#which-skill-do-i-run-when) in the README.

## Prerequisites

- Claude Code v2.1.224 or later, on macOS or Linux (on Windows, inside WSL2): the role sessions message each other.
- Node 18 or later, and git.
- `bd` (beads) on the PATH. `bd version` should answer. On Windows read [Setting up beads](#setting-up-beads) first.
- `uv` on the PATH. `uv --version` should answer. Install it with `curl -LsSf https://astral.sh/uv/install.sh | sh`, or another way from [uv's installation page](https://docs.astral.sh/uv/getting-started/installation/). The plugin does not install it. Without it, `start.js` sets up no team and onboards no product, and it says so before writing anything.
- The delivery plugin installed for this folder only, from a terminal in the folder where you run `/delivery:start`: `claude plugin install delivery@ai-augmentation-systems --scope local` (this folder only, and only for you; the README's Install section has the marketplace step). `--scope project` also installs it for this folder, shared with everyone who uses the folder (it goes into the folder's committed settings). It is never installed for all projects on a machine. The role folders the team prepares each get their own per-folder install. In the commands below, `<plugin-root>` is the plugin's directory: the `installPath` listed for `delivery@ai-augmentation-systems` in `~/.claude/plugins/installed_plugins.json`.
- To run the plugin's own test suite (builders and reviewers of the plugin): bubblewrap (`bwrap`), on Linux. `run-tests.js` runs every suite sealed in a private `/tmp` of its own, a RAM-backed tmpfs capped at `DELIVERY_TEST_TMP_MB` (2048 by default), and refuses to run without it unless an owner record allows it (`DELIVERY_TEST_UNSEALED_RECORD=<id>`). The per-host limit is how many capped runs fit in the memory available: `start.js --check` reports it (`sealed test runs`) and warns below two. Keep the suites running at once on one host under that figure.
- A **private project repo**, `<project-root>`. It holds strategy: the plan under `.delivery/`, the team manifest, and your recorded decisions. `start.js` creates it (`git init`) when it does not exist; add a private remote so plans and records are pushed.
- For an existing product, a **product repo**: a local checkout at `<product-checkout>`, or a clone URL that `start.js` clones next to the project repo as `<project>-product`. It holds code only. Builders get their own worktree of it.

`node <plugin-root>/scripts/start.js --check` checks these and prints the fix for each one missing. It exits 1 when a hard prerequisite (node, git, bd, uv, claude and its version) is missing; the plugin's install state, the project remote, the sealed test runs and Amplifier are rows that warn or inform without failing the run. With `--project <project-root>` it also reports the project repo's remote and the beads database. It reads that project's database, never the one your shell's `BEADS_DIR`, `BEADS_DB` or `BEADS_ACTOR` name. The rows look like this (versions, paths and memory figures are placeholders; the row text is what `start.js` prints):

```
delivery prerequisites
  [pass] node: <version> (need 18 or later)
  [pass] git: git version <version>
  [pass] bd (beads): bd version <version>
  [pass] uv: uv <version>
  [pass] claude (Claude Code): <version> (cross-session messaging needs 2.1.224 or later)
  [pass] delivery plugin: installed (<version>, enabled)
  [pass] sealed test runs: bwrap at <path>; each run may take 2048 MB of memory, <n> MB available: at most <k> at once on this host
All hard prerequisites are met.
```

A plugin older than the copy you are running prints `[warn] delivery plugin: installed <old> is older than this copy (<new>); the installed hooks may lack the shipping team. Fix: update it with /plugin`. Where Amplifier is installed, an `amplifier` row follows: host problems go to it first (`/delivery:amplifier`).

## Setting up beads

beads keeps the team's work items in a database inside the project repo (`.beads/`). Every
machine that runs role sessions has its own copy; machines share it through the project repo's
own git remote, so there is no database server to run and no database password.

**Bringing an existing backlog in.** A product that already tracks its work in beads exports it
from the old tracker (`bd export -o vault-export.jsonl`, run in the old workspace) and passes the
file once: `start.js --project ~/vault-planning --import-beads vault-export.jsonl`. It prints
`imported 3 issues`; the same ids, titles, statuses and dependencies are then in the project's
database and are published with the rest. Every id must start with the team's prefix (`vault-`);
a file with any other prefix, a missing file or a line that is not JSON is refused before
anything is written. Running it again prints `0 new, 3 already present` and leaves edited issues
as they are. `--dry-run` prints `would import 3 issues` and changes nothing; `start.js --check
--project <root>` shows `beads issues: 3 issues`.

**`start.js` does this on every machine; you run nothing by hand.** On each run it:

- creates the database when the project has none (`bd init --skip-agents`, so beads does not
  write its own `AGENTS.md`, `CLAUDE.md` or `.claude/settings.json` over yours), commits only the
  `.beads` files, sets the project repo's `origin` as the sync remote, and publishes the issues
  (`bd dolt push`);
- on a fresh clone, where `.beads/` came with the repo but the database did not, or where the
  project repo already holds the issues, fetches them (`bd bootstrap`) and never runs `bd init`,
  which would start a second, separate history;
- connects an existing database that has no sync remote to the project repo, and publishes it;
- leaves a database that is already connected alone;
- notes a product repo that has its own beads workspace, without importing it: the team's work
  items live in the project repo, and nothing waits on the product's old tracker.

A failed publish is reported with its fix and does not stop the run. `start.js --check` reports
the same state (`beads sync`).

The project repo must be **private**: syncing writes the issue history into it, under
`refs/dolt/data` and a branch named `__dolt_remote_info__`. A Claude Code cloud session cannot
make the first publish: its git proxy refuses pushes outside branches (HTTP 403 on
`refs/dolt/data`, measured), so run `start.js` first on a machine with ordinary git access. Once a machine is set up, sessions
run `bd dolt pull` before work and `bd dolt push` after.

**By hand**, when you are not using `start.js`:

1. On the machine that has the database: `bd dolt remote list`. A repo that already had an
   `origin` when `bd init` ran is wired already. Otherwise:
   `bd dolt remote add origin git+https://<host>/<owner>/<project>.git` (or `git+ssh://git@...`),
   then commit `.beads/config.yaml`.
2. `bd dolt push`. Check it landed: `git ls-remote origin refs/dolt/data` prints one line.
3. On every other machine: clone the project repo, then `bd bootstrap` once. From then on,
   `bd dolt pull` before work and `bd dolt push` after.

Claims: two machines that claim the same item before syncing both succeed locally; the second
push is refused, and its pull stops on a conflict that needs a person. A claim made right after
`bd dolt pull` is refused when someone holds it. Until the plugin's own claim step pulls and
pushes around the claim, keep the sessions that claim work on one machine, or pull first.

**An existing database with no sync remote** (`[warn] beads sync: no sync remote`): `start.js`
connects and publishes it; by hand, run steps 1 and 2 on the machine that holds it, after
`bd export -o .beads/issues.pre-remote.jsonl` as an audit copy. Do not `bd init` again over it.

**Windows.** The released `bd.exe` is not code-signed, and Windows 11's Smart App Control blocks
unsigned programs, a local build included, with no per-program exception. `start.js --check`
reads its state and says which case you are in.

- **Recommended: run the team inside WSL2.** `wsl --install` in an administrator PowerShell,
  then in the Linux shell: install Node, git and Claude Code, clone the project repo into the
  Linux file system (`~/...`, not `/mnt/c/...`), install bd with beads' Linux install script, and
  run `start.js --check` there. Cross-session messaging is documented for macOS and Linux only,
  so this also fixes the `[warn] platform` row.
- **Or turn Smart App Control off** (Windows Security, App and browser control): a machine-wide
  change. It can be turned back on only on Windows 11 25H2 with the April 2026 update or later;
  on older builds turning it off is one-way. Then install with beads' PowerShell installer, which
  checks the download against the release checksums.
- With Smart App Control already off, the installer alone is enough.
- Do not install bd from npm on Windows for this plugin: npm installs a `bd.cmd` shim, which
  Node starts only through a shell (beads' installation notes), and the plugin's scripts and hooks
  start `bd` directly.

Not yet run by this plugin on a Windows machine: the WSL2 path and the registry read are
written from Microsoft's and beads' documentation and tested with stand-ins.

## What `/delivery:start` runs

The skill asks you for the project repo, the product repo, the host name, the preset, the model profile and the permission mode, then runs `start.js` twice: a dry run to show you the plan, then the real run. All inputs are flags; the script never prompts.

```
node <plugin-root>/scripts/start.js --project <project-root> --host laptop --models balanced --product-repo <product-checkout> --dry-run
node <plugin-root>/scripts/start.js --project <project-root> --host laptop --models balanced --product-repo <product-checkout>
```

Other flags: `--launch` (start every role on this machine for you: each runs its first turn headless in its role directory, in the team's permission mode, and joins the team; nobody starts a session by hand; a role that already has a live session, in its role directory or under its `<instance>@<team>` name, is not started again, and none is started when Claude Code's list of open sessions cannot be read; the last lines print the command that opens the role you talk to, with its exact session id), `--keep-alive` (with `--launch`: install the watchdog job that resumes a role when its work is due, and wakes a role with any message sent to it while it was not running; on a host with systemd it first installs the Chief of Staff's own user unit, which starts and restarts that session, unless a unit you wrote yourself already serves its directory, which `start.js --check` then names with the fix), `--preset minimal|full` (default `minimal`: Chief of Staff, Product Manager, Delivery Manager, one builder; `full` adds Staffing, the Progress Observer, the Spike Researcher, the Reality Checker and the Technical Writer; the Reality Checker also joins `minimal` when a declared surface is not scriptable, or with `--reality-checker`), `--models quality|balanced|economy` (default `balanced`; see the README's Models section), `--prefix <bd prefix>` (default: the project directory name), `--runner superpowers|attractor|plain` for the builder (default `plain`), `--permission-mode <mode>` (default `auto`: the sessions run without asking you to approve each step, with the native permission rules still refusing some commands; `default` uses your own Claude Code default and may ask), `--team-dir <dir>` and `--user <name>` (passed to `prepare-role`).

The real run, against a throwaway fixture (paths shortened to placeholders):

```
delivery start: <project-root>
  project repo: create <project-root> and run git init
  manifest: write .delivery/team/team.json and .delivery/team/hosts.json: preset minimal, models balanced, host "laptop", prefix "acme", roles chief-of-staff, product-manager, delivery-lead, builder
  manifest: valid
  product repo: using the checkout at <product-checkout>
  manifest: committed (6380dab)
  beads: run bd init --prefix acme
  beads: no sync remote, and the project repo has no origin to sync through: its issues stay on this machine. Fix: add a private remote, then run start.js again (docs/quickstart.md, "Setting up beads")
  roles (in <team-dir>):
    chief-of-staff: prepared (opus)
    product-manager: prepared (opus)
    delivery-lead: prepared (sonnet)
    builder: prepared (sonnet)

Start each session in its own terminal, the Chief of Staff first:
  cd <team-dir>/chief-of-staff && claude --permission-mode auto --name chief-of-staff@acme
  cd <team-dir>/product-manager && claude --permission-mode auto --name product-manager@acme
  cd <team-dir>/delivery-lead && claude --permission-mode auto --name delivery-lead@acme
  cd <team-dir>/builder && claude --permission-mode auto --name builder@acme
  (--permission-mode auto: the sessions run without asking you to approve each step; the permission settings in each role folder refuse some commands; the rest is rules each role keeps itself. Pass --permission-mode default to be asked instead)

Then:
  1. In every session, run /delivery:team join.
  2. Open the Chief of Staff session and talk to it for decisions and logistics; talk with the Product Manager about product vision.
  3. /delivery:team shows who is live; ask the Chief of Staff for the question ledger to see every decision.
```

The dry run prints the same plan with "would" in front of each write, and writes nothing. Running it again is safe: an existing manifest is kept as it is (and `--preset`, `--models`, `--host`, `--prefix` and `--runner` are not applied to it; if it is uncommitted, for example after a refused run, just those two files are committed), beads is set up as [Setting up beads](#setting-up-beads) describes (an existing database is never re-created), and only roles without a prepared directory are prepared (plus, once `.beads` exists, any prepared role still missing `BEADS_DIR`, which is re-prepared):

```
delivery start: <project-root>
  project repo: exists
  manifest: keeping the existing .delivery/team/team.json and .delivery/team/hosts.json (project "acme", 4 instance(s)); --preset, --models, --host, --prefix and --runner are not applied to it
  manifest: valid
  product repo: none given; a builder prepared in this run gets no product worktree (pass --product-repo <path|url>)
  beads: database present
  beads: no sync remote, and the project repo has no origin to sync through: its issues stay on this machine. Fix: add a private remote, then run start.js again (docs/quickstart.md, "Setting up beads")
  roles (in <team-dir>):
    chief-of-staff: already prepared
    product-manager: already prepared
    delivery-lead: already prepared
    builder: already prepared
```

With a product checkout, `start.js` also names the command that runs its tests (`product tests: ...`). Each pull request's reviewer runs that command, so it works for a product in any language: it is read from the repository's build files (`dotnet test`, `cargo test`, `go test ./...`, `./gradlew test`, `mix test`, `npm test` and others), or from `"test_command"` in `.delivery/team/team.json` when it is set. The Delivery Manager sets it, or you do, when `start.js` says it is not known or when CI runs something else: `team-role.js set-test-command 'make ci'`.

When `bd` is missing, `start.js` still prepares the roles and says how to finish, but ends with exit code 1 and starts no session, because the team has no work tracker yet: install `bd` ([Setting up beads](#setting-up-beads)), then run `start.js` again: it sets up beads and re-prepares each role that lacks `BEADS_DIR`. Onboarding a product on the owner's record writes nothing without `bd`: it is refused, naming the fix. The steps below are what `start.js` does, for doing them by hand.

## 1. Write the team manifest

Create `.delivery/team/team.json` and `.delivery/team/hosts.json` in `<project-root>`. The templates `<plugin-root>/templates/team.json` and `<plugin-root>/templates/hosts.json` are this minimal single-host team; `docs/team-example.md` shows every field of a larger one:

`<project-root>/.delivery/team/team.json`

```json
{
  "project": "acme",
  "prefix": "acme",
  "bd_host": "laptop",
  "budget": { "builders_cap": 1, "staleness_hours": 2 },
  "roles": [
    { "id": "chief-of-staff",  "brief": "delivery/chief-of-staff",  "host": "laptop", "model": "opus",   "mode": "delegate" },
    { "id": "product-manager", "brief": "delivery/product-manager", "host": "laptop", "model": "opus" },
    { "id": "delivery-lead",   "brief": "delivery/delivery-lead",   "host": "laptop", "model": "sonnet" },
    { "id": "builder",         "brief": "delivery/builder",         "host": "laptop", "model": "sonnet", "runner": "plain", "large_model": "opus" }
  ]
}
```

`<project-root>/.delivery/team/hosts.json`

```json
{
  "hosts": {
    "laptop": { "kind": "pc", "bd": "native", "headless": false, "desktop_apps": true }
  }
}
```

What the fields mean, as `scripts/lib/manifest.js` checks them:

- `project`, `prefix` and `bd_host` are required. `prefix` is the bead id prefix. `project` also names the default team directory, `<project-root>/../<project>-team`.
- The product repository is not named in the manifest: you pass its local checkout to `prepare-role` (step 3).
- Each role needs an `id` (lower case, digits, `-`), a `brief` (`delivery/<role>` for the plugin's role files in `roles/`, or `project/<name>` for a brief under `.delivery/team/briefs/`), a `host` that is a key in `hosts.json`, and a `model`: any model name Claude Code accepts (`opus`, `sonnet` and `haiku` are checked; another name is passed through with a warning). Leave it out to use the role brief's `default_model`. The model is how you set the cost of each role.
- Optional: `mode` (`default` or `delegate`), `runner` for builders (`superpowers`, `attractor` or `plain`), `large_model` for builders (the model their subagents get on a `size-L` bead, exported as `DELIVERY_LARGE_MODEL`; default `opus`), `count` for several instances (`builder-1`, `builder-2`, ...), `steward: true` (see below; `start.js` marks the builder), and `retired: true` for an instance that has left.
- A team on more than one host needs, on each host that is not `cloud`, one role with `"steward": true`. A single-host team needs none.
- The number of builders may not exceed `budget.builders_cap`. `staleness_hours` is when `/delivery:team` calls a silent session stale.

Commit the manifest. The hooks read it from this checkout. Once the watchdog job is installed the checkout follows its remote's default branch by itself, hourly ([how](reference.md#every-project-follows-its-main-branch)); until then pull it (`git pull --ff-only`) before preparing or restarting a role.

## 2. Create the beads database

`start.js` does this ([Setting up beads](#setting-up-beads)). By hand: in `<project-root>`, run `bd init --prefix acme` with the same prefix as `team.json` on the first machine, and `bd bootstrap` on every other one. Do this before step 3: `prepare-role` sets `BEADS_DIR` for a role only when `<project-root>/.beads` already exists, and `bd` cannot find the database from a role directory without it.

## 3. Prepare one directory per role

Run once per instance. It is safe to run again.

```
node <plugin-root>/scripts/prepare-role.js --project <project-root> --instance chief-of-staff
node <plugin-root>/scripts/prepare-role.js --project <project-root> --instance product-manager
node <plugin-root>/scripts/prepare-role.js --project <project-root> --instance delivery-lead --product-repo <product-checkout>
node <plugin-root>/scripts/prepare-role.js --project <project-root> --instance builder --product-repo <product-checkout>
```

Each run prints the role directory it made, `<team-dir>/<instance>`. Options: `--team-dir <dir>` to put the role directories elsewhere, `--user <name>` for the beads actor name (default: your login name). A builder without `--product-repo` gets a warning and no product worktree.

A role directory holds:

```
<team-dir>/builder/
  .claude/settings.local.json   model, role environment, plugin enabled, the lane's own commands pre-allowed
  .delivery-role.json           the role marker: which instance this is and where the project is
  CLAUDE.local.md               the composed role brief and team rules (re-rendered at every start)
  project/                      a clone of the project repo
  product/                      builders only: a worktree of the product repo on branch team/<instance>
```

`prepare-role` does not set a permission mode, and it refuses an instance marked `retired`. A team that is already prepared is made smaller in the order [Making a prepared team smaller](reference.md#making-a-prepared-team-smaller) gives.

## 4. Start each session in its role directory

Start the Chief of Staff first, so the others can report to it (a team without one: [below](#a-team-without-a-chief-of-staff)). In a separate terminal for each role:

```
cd <team-dir>/chief-of-staff
claude --permission-mode <mode> --name chief-of-staff@<team>
```

`<mode>` is your choice for that role (`claude --help` lists the modes). The role's native permission rules refuse some commands, and the role gate in the folder's settings refuses a merge or a story close that has not earned it, a push to the product's default branch, and a claim of a bead that is held or that another session has live; nothing else checks the rest. The model comes from the role's `settings.local.json`. Name each session `<instance>@<team>`, where `<team>` is the bead prefix in `team.json` without a trailing `-` (start.js prints the exact command): session names are shared by every Claude Code session on the machine, so two teams on one host that both named a session `chief-of-staff` would reach each other's. `/delivery:team join` reports to the Chief of Staff by the name `ListAgents` shows for its session, or by its `uds:` address: the `<instance>@<team>` name says which session is which role, but `SendMessage` refuses any name with `@`. A role session's message to a name that can reach another team's session is refused, and the refusal lists this team's live sessions by the name to send to. The plugin registers no hook: Claude Code loads the role's `CLAUDE.local.md` by itself, and the session registers itself in the roster with `node <plugin>/scripts/team-join.js register` (the `/delivery:team join` step runs it), after which `team-status.js` shows it `live`.

## 5. Join, then check the team

In each session, run:

```
/delivery:team join
```

It checks the role marker, runs `bd prime`, confirms the session is `live` in the roster, and reports to the Chief of Staff (the Chief of Staff reports to you). Then, in any session:

```
/delivery:team
```

It runs `team-status.js` and shows every instance with its session and state. A healthy start looks like this (from a test fixture):

```
| Instance | Role | Host | Model | Session | State |
|---|---|---|---|---|---|
| chief-of-staff | chief-of-staff | laptop | opus | <session-id> | live |
| product-manager | product-manager | laptop | opus | <session-id> | live |
| delivery-lead | delivery-lead | laptop | sonnet | <session-id> | live |
| builder | builder | laptop | sonnet | <session-id> | live |

Manifest: <project-root> at <commit>

Operator entries unpublished: 0
Operator inputs pending a record: 0
Inferred answers awaiting ratification: 0

To change a model: edit roles[].model in .delivery/team/team.json, rerun prepare-role for that instance, restart its session.

No drift.
```

To give the team work, plan with the pipeline skills (the Product Manager writes `.delivery/initiatives/<initiative>/`, the Delivery Manager writes stories), then the Delivery Manager runs `/delivery:materialise <initiative>` to turn the roadmap, stories and spikes into beads.

The State column says what each role is doing now:

- `live`: seen within `staleness_hours`, and a session of it is open now.
- `not running`: seen within `staleness_hours`, and its session has ended. This is normal for a role started by `--launch` or by the watchdog: it runs one headless turn at a time, and the watchdog job (`--keep-alive`) starts it again when its work is due. To open one yourself, run `claude --resume <its Session>` in its role directory. `claude --continue` does not find it: Claude Code leaves headless sessions out of `--continue`. Do not open a role while it is `live`: two sessions on one conversation lose messages.
- `stale`: not seen within `staleness_hours`. `missing`: never joined.

When the open sessions cannot be listed, a warning says so and `live` then means only that the role was seen lately.

**When something is wrong**, ask one command. It changes nothing, needs no role, and answers in seconds, also when much is broken:

```
node <plugin-root>/scripts/look.js --project <project-root>
```

To ask in your own words instead, in any session with the plugin: `/delivery:help what is wrong with my team?` It gives one answer, about the worst thing found. The first line of the command says whether the team works. Then come the problems, the worst first, each with why, the next step, who may take it, and the command. Without `--project` it shows every team on this machine.

**When a role must start, stop or restart now** and the usual way is closed (the Chief of Staff is down, or the role has used up its starts of the day), type one sentence, as a message of its own, in an idle chat with the Chief of Staff, the Product Manager or any Claude session without a role on that machine:

```
Break glass: start the Builder of my-project
```

Or say it in your own words, and tap Yes in the question box the session shows. The reply is one line: `Started: the Builder of my-project, 20:14. It still runs a minute later.` It lifts the limit on starts for that one role and nothing else: your pause, the plugin version and the limit on sessions hold as always. See [Break glass](reference.md#break-glass-break-glassjs).

**When a new version of the plugin is wrong**, say in the same chat that you want to go back, and tap Yes in the box. Every project on the machine returns to the last version that ran here for an hour without a failure, and stays there until you say "install the newest". Your Chief of Staff tells you when it is done, and asks you when a newer version is out.

## A team without a Chief of Staff

No preset leaves the Chief of Staff out. Write `team.json` and `hosts.json` yourself ([step 1](#1-write-the-team-manifest)) without the `chief-of-staff` role, commit them, and run `start.js` as usual: it keeps an existing manifest. `--launch` starts every role in it, `--keep-alive` installs the watchdog job and no Chief of Staff unit, and the last lines name the Product Manager as the role to talk to.

- **Who it reports to:** you, through the Product Manager's session, which can record what you type there as a decision or a delegation (`operator.js record`, `operator.js delegate`).
- **What does not work without one:** the briefing and the question ledger. Only a Chief of Staff can ask you a recorded question or answer one on your behalf (`operator.js ask`, `operator.js answer`), and the other roles' briefs send their questions to it, so read their open questions in their own sessions.
- **A product another team's Chief of Staff onboarded** is a different case: its own `chief-of-staff` role is retired with `served_by`, and that Chief of Staff answers for it.

## 6. Your first conversation

Talk to the Chief of Staff in its session, in your own words. For each thing you say, in the same turn, it:

1. **sees** your words with `operator.js pending`, which reads them from the session's own transcript;
2. **records** a decision with your exact words (`operator.js record`) or **acknowledges** anything else (`operator.js ack`; `ack --pending --reason 'conversational'` for chat); a standing preference is a delegation ([operator-reference.md](operator-reference.md));
3. **delegates** the work: it turns your ask into a bead, or finds the bead that holds it, and routes it to a role;
4. **sends the record id** with `SendMessage` to every session that needs it. That session runs `operator.js verify <id>` and acts.

`/delivery:decision` holds the full loop.

To see every question the team asked you and how each was answered, ask for the ledger, or run it yourself:

```
node <plugin-root>/scripts/operator.js ledger --project <project-root>
```

To check a record yourself:

```
node <plugin-root>/scripts/operator.js verify <id> --project <project-root>
```

Reading (`verify`, `show`, `pending`, `find`, `ledger`) works from any directory. Writing works only from a role session.

## A worked example

The output below was produced by running these commands against a throwaway fixture (the same kind the tests build). Times, machine and session ids are shortened to placeholders. Every command is `node <plugin-root>/scripts/operator.js ...`, run in the session named in brackets.

**Earlier, you told the Chief of Staff:** "Export orders as CSV first; JSON can wait." It captured and recorded that:

```
[chief-of-staff]$ operator.js sync
added 1 (ok)
[chief-of-staff]$ operator.js pending
Operator inputs with no record or ack (1):
  in-laptop-000001  <time>  "Export orders as CSV first; JSON can wait."
[chief-of-staff]$ operator.js record --cite in-laptop-000001 --quote 'Export orders as CSV first' --statement 'The orders export ships as CSV first; JSON later' --scope bead:acme-12
refused (quote_negated): in the input the quoted words sit next to a negation or a hold (not, never, no, stop, wait, ...) that the quote leaves out; quote at least: «Export orders as CSV first; JSON can wait.» (operator.js show in-laptop-000001 prints the operator's words)
[chief-of-staff]$ operator.js record --cite in-laptop-000001 --quote 'Export orders as CSV first; JSON can wait.' --statement 'The orders export ships as CSV first; JSON later' --scope bead:acme-12
dec-chief-of-staff-000001
```

The first attempt was refused because the quote dropped "JSON can wait". A quote must not lose a negation or a hold.

**The builder asks which format to use.** It sends the question to the Chief of Staff, not to you. The Chief of Staff searches the record first, finds your earlier decision, and answers from it:

```
[chief-of-staff]$ operator.js find --scope bead:acme-12 --text 'csv'
dec-chief-of-staff-000001 decision scope bead:acme-12: The orders export ships as CSV first; JSON later (operator: "Export orders as CSV first; JSON can wait.")
in-laptop-000001 input: Export orders as CSV first; JSON can wait.
[chief-of-staff]$ operator.js answer --cite dec-chief-of-staff-000001 --question 'Which file format should the orders export use?' --answer 'CSV' --confidence settled --scope bead:acme-12
ans-chief-of-staff-000002
```

It sends `ans-chief-of-staff-000002` to the builder, which checks it:

```
[builder]$ operator.js verify ans-chief-of-staff-000002
VERIFIED ans-chief-of-staff-000002
  ans-chief-of-staff-000002  answer: CSV [settled] (by chief-of-staff [chief-of-staff] host laptop machine <machine-id> session <session-id>, <time>)
    question: "Which file format should the orders export use?"
  dec-chief-of-staff-000001  decision: The orders export ships as CSV first; JSON later (by chief-of-staff [chief-of-staff] host laptop machine <machine-id> session <session-id>, <time>)
  in-laptop-000001  input (human, host laptop, session <session-id>, <time>)
    cited in context: "«Export orders as CSV first; JSON can wait.»"
  records/chief-of-staff: heads: recorded (2 entries)
  inputs/laptop: heads: recorded (1 entries)
operator said: "Export orders as CSV first; JSON can wait."
```

You were not asked anything.

**The builder asks something new:** should the export include cancelled orders? No record covers it, so the Chief of Staff logs the question for your next briefing:

```
[chief-of-staff]$ operator.js find --scope bead:acme-12 --text 'cancelled'
nothing found
[chief-of-staff]$ operator.js ask --text 'Should the CSV export include cancelled orders?' --asker builder --bead acme-12 --options 'A: leave them out|B: include them, flagged' --approves 'A: leave them out|B: include them, flagged' --recommendation 'B'
q-chief-of-staff-000003
put it to the owner as: acme: Should the CSV export include cancelled orders?
[chief-of-staff]$ operator.js ledger --status open
...
| Question id | Question | Asker | Bead | Asked | Status | Answer | Record | Operator's words | Confidence |
|---|---|---|---|---|---|---|---|---|---|
| q-chief-of-staff-000003 | Should the CSV export include cancelled orders? (recommended: B) | builder (builder) | acme-12 | <time> | open |  |  |  |  |
```

**In the briefing it asks you once, with the options and its recommendation. You reply "B".** It records your one-letter answer against that question:

```
[chief-of-staff]$ operator.js sync
added 1 (ok)
[chief-of-staff]$ operator.js pending
Open questions (1):
  q-chief-of-staff-000003  Should the CSV export include cancelled orders? (bead acme-12) [recommended: B]; asked <time>, waits 2 min, not put to the owner yet
Operator inputs with no record or ack (1):
  in-laptop-000002  <time>  "B"
[chief-of-staff]$ operator.js record --cite in-laptop-000002 --quote 'B' --statement 'The CSV export includes cancelled orders, flagged' --scope bead:acme-12 --answers q-chief-of-staff-000003
dec-chief-of-staff-000004
[chief-of-staff]$ operator.js pending
nothing pending
```

It sends `dec-chief-of-staff-000004` to the builder. The builder checks it and sees the question beside your answer:

```
[builder]$ operator.js verify dec-chief-of-staff-000004
VERIFIED dec-chief-of-staff-000004
  dec-chief-of-staff-000004  decision: The CSV export includes cancelled orders, flagged (by chief-of-staff [chief-of-staff] host laptop machine <machine-id> session <session-id>, <time>)
    answers q-chief-of-staff-000003: "Should the CSV export include cancelled orders?" (asked <time>, 0 minutes before the answer)
  in-laptop-000002  input (human, host laptop, session <session-id>, <time>)
    cited in context: "«B»"
  records/chief-of-staff: heads: recorded (4 entries)
  inputs/laptop: heads: recorded (2 entries)
operator said: "B"
```

An id that does not check out is refused, and the builder asks the Chief of Staff for a real one:

```
[builder]$ operator.js verify dec-chief-of-staff-000099
NOT VERIFIED dec-chief-of-staff-000099: not_found: record dec-chief-of-staff-000099 was not found (operator.js refresh pulls other hosts)
```

In the fixture each write also printed `unpublished (no remote)`, because the throwaway project repo has no remote. With a remote, each write ends with a best-effort commit in the private operator store (`.git/delivery-operator/`, never your checkout) and a push to the remote's `delivery-operator` branch (`operator.js publish`); the session needs push access, and branch rules must allow that branch. You never pull for operator records: `operator.js refresh` fetches them into the store. `pending`, `find`, `ledger`, `problems` and every write run it first; `verify` and `show` run it only when the id is not found locally.

What `verify` proves and what it does not is listed under **Limits** in the README's "Operator decisions" section. In short: this is tamper-evidence for cooperative sessions, not a security boundary.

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

One more command applies part of this after you confirm each role: `start.js --migrate --apply --project <project>`, run in your own terminal. It re-prepares a role directory whose settings are out of date, one role per typed `yes`, with a backup and an undo line for every file it changes, then restarts each idle session still on an older plugin, one per typed `yes`. It also rewrites an out-of-date launcher, job shim, unit or timer on a typed `yes`, keeping each file first; a unit or timer that is not installed is offered only for a product you name with `--install <product>`. The host's front door, the one Remote Control server that takes new sessions you start from the Claude app when every role server is full, is offered the same way with `--install front-door`: it shows the unit, the command line and the undo first and installs only on your typed `yes` (away from the host, tell the Chief of Staff yes instead: the host manager installs it on that record, `--owner-record <dec-...>`, with no terminal); a listener unit you wrote yourself (such as `claude-rc.service`) is left alone. `host-manager.js install-front-door --dry-run --project <project>` shows the same without writing anything. What it does and does not touch, the lock, the signals and the project clone are in the reference's "After an update".

## What is not automated yet

- **Other hosts are started on those hosts.** `start.js --launch` starts the roles whose host is this machine and names the ones that are elsewhere: run it on each of those hosts. Adding a role later means `scripts/team-role.js add <role-id>` (Staffing runs it) or editing `team.json`, then `start.js` (or `prepare-role`) again.
- **The roster is per host.** `/delivery:team` reports only the roles on the host it runs on.
- **The watchdog is installed once per host.** A session that stopped (a usage limit, a closed terminal) is woken by a host job. Starting the team with the keep-alive option installs it. By hand, `watchdog.js install` shows what it writes, `watchdog.js install --apply` writes it, and `watchdog.js uninstall` removes it ([details](reference.md#the-watchdog-stalls-and-the-wake)). Run it from a terminal outside any role directory: role sessions cannot. The job also installs each plugin version the team's gate merged, so nobody runs `claude plugin update` by hand. Without it, start a stopped session again in its role directory; it loads its role from `CLAUDE.local.md` and registers itself again with `team-join.js register`.

## Quick start for an agent

For an agent that has been asked to set up a delivery team for a person. Follow it without asking; stop at the first step whose check fails and report that step and its output. Each step marks the check it proves, so the Reality Checker can run it on a real install.

1. **Read:** `README.md` ("Start here" and "Prerequisites") in the plugin, and the `team.json` template at `<plugin-root>/templates/team.json`. You need three values from the person, or from the project's record: the project repo path, the product repo (a checkout or a clone URL, or none) and the host name of this machine.
2. **Check the machine.** Run `node <plugin-root>/scripts/start.js --check --project <project-root>`.
   - Check `quickstart-prereqs`: the last line is `All hard prerequisites are met.` and the exit code is 0. If it names a missing prerequisite, the row's `Fix:` is the next step; do not go on.
3. **Dry run.** Run `node <plugin-root>/scripts/start.js --project <project-root> --host <host> --product-repo <product-checkout> --dry-run`.
   - Check `quickstart-dry-run`: the output has a `manifest:` line naming the preset and the roles, and every write line says `would`. Nothing was written: the team manifest named on the `manifest:` line does not exist afterwards.
4. **Run it and start the team.** Run the same command without `--dry-run`, adding `--launch --keep-alive`.
   - Check `quickstart-launch`: each role on this host prints `started (pid ...), joining the team`, then `keep-alive: watchdog job installed`.
5. **Confirm the team is live.** Run `node <plugin-root>/scripts/team-status.js --project <project-root>`.
   - Check `quickstart-live`: every instance row ends in `live` or `not running` (it joined, and its first turn has ended). A role still starting shows `missing`; wait and run it again rather than starting it a second time.
   - Only after a role shows `live` or `not running`, rerun the step 4 command as a check: that role now prints `already started` or `already running`, and nothing is created twice. Rerunning it earlier would start the role a second time, because a role is skipped only once it has written its session id.
6. **Hand over to the person.** Give them the `Talk to the Chief of Staff` line the run printed, word for word: `cd <team-dir>/chief-of-staff && claude --resume <session-id> --permission-mode auto`, with the exact session id. (Where the Chief of Staff runs under its own user unit, the line names the session to open in the Claude app instead.) From then on they talk to the Chief of Staff; you carry nothing between sessions and ask them nothing a session can do.

The Reality Checker runs the four checks above on the real install after each release; a step whose output no longer matches fails its check and this page is fixed, not the check.

## Troubleshooting

**1. "This directory was not prepared as a role", or a write refused with `not_allowed`.** The role marker `.delivery-role.json` is missing, or the session is not in its role directory, or `DELIVERY_ROLE` does not name the marker's instance. Run `prepare-role` for that instance and start the session in the directory it prints. Without a valid marker `operator.js` refuses every write:

```
refused (not_allowed): no valid role marker for this session, so nothing can be recorded here; run operator.js from a delivery role session (prepare-role writes the marker and sets DELIVERY_ROLE). Reading (verify, show, pending, find, ledger) works anywhere
```

**2. `bd` cannot find the database.** From a role directory `bd where` says `No active beads workspace found`, and `/delivery:team` warns `bd unreachable from role directories: run bd init in the project root, then rerun prepare-role so the roles get BEADS_DIR`. The role's `settings.local.json` has no `BEADS_DIR`, usually because `prepare-role` ran before `bd init`. Run `bd init` in `<project-root>` if needed, run `prepare-role` again for each instance, and restart the sessions.

**3. `bd` fails on Windows, or `[FAIL] bd (beads)` names Smart App Control.** See [Setting up beads](#setting-up-beads), Windows. Blocks are also logged in Event Viewer under Microsoft-Windows-CodeIntegrity/Operational.

**4. `format_unrecognised`.** `operator.js sync` or `record` reports that the transcript format was not recognised. Capture relies on an undocumented field the harness writes on each transcript entry; when it changes, recording fails closed rather than trusting what it cannot read. Nothing is recorded until the transcript reader in `scripts/lib/transcript.js` is updated. Tell whoever maintains the plugin; `operator.js sync --format-check` shows the state.

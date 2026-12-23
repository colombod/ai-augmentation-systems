---
description: Start a shipping team for a project from your ordinary Claude Code session: check the prerequisites, ask a few questions, write the team manifest, create the beads database, prepare one directory per role, and print the command that starts each role session. Run it in your own session, never in a role session. Safe to run again: it never overwrites a manifest and only prepares missing roles.
argument-hint: "[project path]"
---

# Start a shipping team

> **Context integrity.** This skill's full text must be in context while you execute it. If it was compacted away, re-invoke it with the Skill tool before acting.

You are helping the human (the operator) start a team of role sessions for a project. Everything that writes is done by `start.js`; you ask the questions and run it. Do not write the manifest or prepare roles by hand.

**The script.** `node ${CLAUDE_PLUGIN_ROOT}/scripts/start.js`. If `${CLAUDE_PLUGIN_ROOT}` is empty in your shell, read `~/.claude/plugins/installed_plugins.json`, take the `installPath` of `delivery@ai-augmentation-systems`, and use `node <installPath>/scripts/start.js`; say which path you used.

1. **Not in a role session, except the Chief of Staff's.** If the environment variable `DELIVERY_ROLE` is set, or a `.delivery-role.json` exists in the working directory or above it, this is a role session. In the Chief of Staff's session (`DELIVERY_ROLE_ID` is `chief-of-staff`), the owner asked in chat to onboard a product: follow "Onboarding a product" in your brief (`start.js --project <dir> --owner-record <dec-id> --record-project <your project root>`), which asks no questions and starts no session, and skip the steps below. In any other role session, stop: "This is the role session <instance>. Run /delivery:start in your own ordinary session, outside any role directory." Do nothing else.

2. **Prerequisites.** Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/start.js --check` and show its output verbatim. If it exits 1, list each `FAIL` line with its fix and stop until the human has fixed them. `warn` and `????` lines do not stop you; mention them in one line each.

   **Plugin scope.** When the check says the plugin is not installed, recommend the install for this folder only: `claude plugin install delivery@ai-augmentation-systems --scope local`, run in a terminal in this folder (the same install each role folder gets). Name the other scopes only as the human's choice: project scope shares it with everyone who uses the folder, and `--scope user` installs it for every project on this machine.

3. **Ask.** Use `AskUserQuestion` (one call, several questions) for:
   - **Project repo:** where the private project repo is, or should be created. It holds the plan, the team manifest and the operator's decisions; it should be private. Default: `$ARGUMENTS` if given, otherwise the current directory when it is a git repo.
   - **New or existing:** a new project with no code yet, or an existing product. For an existing one, ask for the product repo as a local checkout path or a clone URL; builders get their own worktree of it. For a new one, say the team can be started now without a product repo and a builder prepared later.
   - **Host name:** the name this machine has in the manifest. Default: the short hostname (`hostname -s`).
   - **Preset:** recommend `minimal` (Chief of Staff, Product Manager, Delivery Manager, one builder). `full` adds Staffing (owns the roster), the Progress Observer (keeps the record true, runs on haiku) the Spike Researcher (answers technical unknowns), the Reality Checker (runs checks on the real customer surface with browser control or computer use) and the Technical Writer (keeps the README, quick start and reference true to the shipped version). The Reality Checker joins either preset by itself when a declared surface is not scriptable; `--reality-checker` adds it otherwise.
   - **Models:** recommend `balanced` (opus for the Chief of Staff and the Product Manager, sonnet for the Delivery Manager and builders, haiku for the Progress Observer). `quality` also puts the Delivery Manager on opus; `economy` puts the Chief of Staff, Product Manager and Delivery Manager on sonnet and Staffing on haiku. Builders give their subagents a stronger model for size-L stories in every preset. A model can be changed later in `team.json`.
   - **Permission mode** for the role sessions: `auto` by default, so the team runs without asking the human to approve each step (team rule 0: the human is not the team's approver). Offer `default` (each session uses the human's own Claude Code default and may ask) or another mode `claude --help` lists only if the human asks. Say that the permission settings written into each role folder refuse some commands whatever the mode, and that the rest of each role's rules are kept by the role itself.

   Then run `start.js --check --project <project repo>` once more if the project repo already exists, and mention a missing remote as a warning.

4. **Dry run.** Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/start.js --project <project repo> --host <host> --preset <preset> --models <models> [--product-repo <path or url>] [--permission-mode <mode>] --launch --keep-alive --dry-run` and show the plan verbatim. Ask the human to confirm it.

5. **Real run.** Run the same command without `--dry-run` and show the output verbatim. If it exits non-zero, show the refusal and stop; never work around it. If it says a manifest already exists, that manifest is kept as it is; say so.

6. **The team starts itself.** `--launch` starts every role on this machine in its role directory, in the team's permission mode, and each joins the team in its first turn; `--keep-alive` installs the watchdog job that resumes a role when its work is due. The human starts nothing by hand. Run `/delivery:team` after a minute and show who has joined. Give the human the `Talk to ...` line the run printed exactly as printed: it holds the session id, and `claude --continue` does not find a role session. Roles on another machine start with the same command run there (`--host` that machine's name). Leave out `--launch` only if the human asks to start the sessions themselves; then give them the printed `cd ... && claude ...` lines.

7. **How to use the team.** End with these five lines, in your words:
   - Talk to the Chief of Staff for decisions and logistics, and with the Product Manager about product vision; the other sessions send their questions to the Chief of Staff, not to you. (When the team has no Chief of Staff, say what the run printed instead.)
   - It answers from what you already decided, and asks you the rest once, in one ranked briefing.
   - Each of your decisions is recorded with your exact words; to see every question and answer, run `node <plugin root>/scripts/operator.js ledger --project <project repo>`, or ask the Chief of Staff.
   - `/delivery:team`, in any session, shows who is live, not running (its turn ended; it is started again when work is due), stale or missing.
   - When something is refused or blocked, the message names the way out; docs/quickstart.md in the plugin has the troubleshooting list.

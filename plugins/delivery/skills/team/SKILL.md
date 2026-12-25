---
description: Show the shipping team — every role instance in team.json, which session holds it, whether it is live, not running, stale or missing, and any drift between the manifest and the roster (read-only). With "join", run in a role session that has just started — confirm the role marker and brief, prime beads, check the roster registration and report to the Chief of Staff.
argument-hint: "[join]"
---

# Team: status and join

> **Context integrity.** This skill's full text must be in context while you execute it. If it was compacted away, re-invoke it with the Skill tool before acting.

If `$ARGUMENTS` is `join`, do **Join** below and nothing else. Otherwise do **Status**.

## Status

Read-only. This part reports; it changes nothing.

1. Resolve the project root: the `project_root` in `.delivery-role.json` when this is a role session (found upward from the working directory), then `DELIVERY_PROJECT_ROOT` from the environment, then the directory holding `.delivery/team/team.json` found upward from the working directory. If none is found, say so and stop.
2. Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/team-status.js --project <root>` and show its output verbatim.
3. If the output has a `## Roster drift` section, say in one line who owns each kind: missing or extra instances and wrong models belong to Staffing when the team has one, otherwise to the operator through the Chief of Staff (the host's steward applies the fix either way); a stale instance's claims belong to the Progress Observer when the team has one, otherwise the Delivery Manager releases them. Do not fix anything yourself.
4. Plan drift. For each initiative under `.delivery/initiatives/` that has a `roadmap.md`, run `node ${CLAUDE_PLUGIN_ROOT}/scripts/materialise.js --project <root> --initiative <slug> --check` and show its output. The Delivery Manager owns a changed roadmap, title and phase drift, stories or spikes without a bead, dependency drift and stray roadmap beads; the Product Manager owns a closed phase review whose roadmap phase is not marked `(done)`.
5. If the user asks why the team does not work, answer as `/delivery:help` does: run `node ${CLAUDE_PLUGIN_ROOT}/scripts/look.js --answer --project <root>` and give that one answer. For the whole list run `node ${CLAUDE_PLUGIN_ROOT}/scripts/look.js --answer --all --project <root>` and show its output: what is broken, what holds it, the next step and who may take it. It reads only. When it prints a sentence that starts with `Break glass:`, that is for the user to type here, as a message of its own; then run `node ${CLAUDE_PLUGIN_ROOT}/scripts/break-glass.js start <role> --project <root> --why '<reason>'` and show its reply. If it prints a question box instead, show that box word for word and run the same command again.


## Join

Run in a role session that has just started in its role directory. You are being asked to confirm the role this directory was prepared for. Do these steps in order and stop at the first that fails.

1. **Find the marker.** Read `.delivery-role.json` in the working directory or an ancestor. If there is none, stop: "This directory was not prepared as a role. A steward runs `node ${CLAUDE_PLUGIN_ROOT}/scripts/prepare-role.js --project <projectRoot> --instance <id>` first, then starts a session in the directory it prints." Do not create one.
2. **Confirm the brief is loaded.** Claude Code loads `CLAUDE.local.md` from the role directory by itself, so your context should already start with `# Role: <instance>`. If it does not, read `CLAUDE.local.md` in the role directory now and treat it as binding.
3. **Prime beads.** Run `bd prime`. If `bd` does not answer, stop and say so; do not continue on memory.
4. **Register.** The plugin registers no hook, so you register yourself: run `node ${CLAUDE_PLUGIN_ROOT}/scripts/team-join.js register` from your role directory (it writes only your own roster entry and records your transcript, so a working session stays `live`; a long session can run it again to refresh, and refuses a directory that is not a role directory; running it again is harmless). Then run `node ${CLAUDE_PLUGIN_ROOT}/scripts/team-status.js --project <project_root from the marker>` and confirm your instance shows `live` with this session. If `register` refuses or the row is not `live`, say what it printed and stop.
5. **Report.** Send one message to your team's Chief of Staff by the name `node ${CLAUDE_PLUGIN_ROOT}/scripts/session-address.js chief-of-staff` prints (the name `ListAgents` shows for its session: one Claude Code made up, such as `chief-of-staff-bf`, which changes when the session restarts), or by the `uds:` address a message from it came with. Never by `<instance>@<team>` (the Session column of your brief says which session is which role, but `SendMessage` refuses any name with `@`), and never by a name you guessed: session names are shared by every team on this machine. When SendMessage refuses a name, its refusal lists this team's live sessions by the name to send to; send to the Chief of Staff's. When it says no session of this team can be reached, or `session-address.js` says the team has no `chief-of-staff` role, skip the report: step 4 already recorded your start on the roster. The message carries: your instance id, your host, your model, and either your current claim or "idle, could take: <one bead from bd ready>". If you are the chief-of-staff instance, report to the operator instead.

Then act as your role. Do not narrate these steps beyond one line each.

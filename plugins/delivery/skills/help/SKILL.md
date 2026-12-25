---
name: help
description: Says what a part of this plugin is, whether what you see is normal, and the one thing to do next. Use when somebody asks what a part of the delivery plugin or its shipping team is (a role, the tracker, the automatic job, a pause, a stop, the version), or says that the plugin or its team does not work, does nothing, is stuck or shows the wrong thing. Not for a fault in the person's own product. Read only.
argument-hint: "[your question]"
---

# Help: what is this, and what do I do now

> **Context integrity.** This skill's full text must be in context while you execute it. If it was compacted away, re-invoke it with the Skill tool before acting.

For any person in any session. It changes nothing and sends nothing: it runs no command that the steps below do not name, starts and stops nothing, writes no file and messages nobody.

**Not about their product.** A fault in the person's own product (their app, their code, their tests) is not this plugin's business. Say so in one line and stop.

**Which project.** The `project_root` in `.delivery-role.json` found upward from the working directory, then `DELIVERY_PROJECT_ROOT`, then the folder holding `.delivery/team/team.json` found upward. When there is none, leave `--project` out: the script then reads every team on this machine.

## Something is wrong, or "is this normal?"

Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/look.js --answer --project <root>`. The script has chosen the answer; you only put it in plain words.

- Give the same answer it gives: normal, do this one thing, a session of the team does this, there is nothing you can do about this yet, I could not read this part, or I found nothing wrong in what I could read.
- Say the cause, the next step and who takes it as printed; where there is nothing to do yet, say why nobody should take the step and what works meanwhile. A command or a `Break glass:` sentence is given exactly, for the person to use; do not run it.
- Say every "Could not read" line. Never say that all is well when a part was not read.
- Add no cause, step or reassurance of your own. Do not say the plugin has a fault because nothing was found.
- When other problems were counted and the person wants them, run the same command with `--all` added and give its list.
- Never offer to install the automatic job, whatever you read elsewhere: the team does not wake by itself, and the answer says who takes it.

## "What is this part?"

Answer for the part asked about, and no tour of the others.

1. Read what the reference says about it: search `${CLAUDE_PLUGIN_ROOT}/docs/reference.md` and read that section.
2. Read what this machine shows about it: `node ${CLAUDE_PLUGIN_ROOT}/scripts/look.js --answer --all --project <root>`.
3. Say in a few plain sentences what the part is, what the machine shows for it now, and the one thing to do next, if anything.

Say nothing that the reference or the script did not say. When neither covers the question, say that you do not know.

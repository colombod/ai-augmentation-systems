---
description: Assess acceptance of a completed sprint — criteria actually met, design system conformance, persona journeys now possible, and what the wave taught. Use after /delivery:sprint. Produces an acceptance verdict and feeds the next planning cycle.
argument-hint: "[sprint-or-initiative]"
---

# Sprint acceptance review

> **Context integrity.** This skill's full text must be in context while you execute
> it. Compaction keeps only a budgeted slice of invoked skills, and a long pipeline
> session exceeds that budget — so if this text was compacted away, or this session
> resumed mid-phase, re-invoke the skill with the Skill tool before acting. A phase
> run from a summary of its skill is how a Narrated artifact happens.

Sprint: **$ARGUMENTS** (defaults to the most recent sprint)

**"Look back at the sprint" means only *Look back* below; the full review is for a finished phase.**

The closing gate of an implementation wave. This decides whether the sprint is **accepted**, and it feeds what it learns back into planning.

## Conventions

Before reading or writing anything below, Read `${CLAUDE_PLUGIN_ROOT}/references/conventions.md` (if `${CLAUDE_PLUGIN_ROOT}` is empty, use the `installPath` of `delivery@ai-augmentation-systems` from `~/.claude/plugins/installed_plugins.json`).
Its sections **Where `.delivery/` resolves to**, **Which initiative**, **Language**, **Writing, then revising** bind this skill as if written here.

## Gate check

Read the sprint log in `.delivery/sprints/`, the stories it covered, `.delivery/initiatives/<initiative>/prd.md`, `.delivery/initiatives/<initiative>/prioritization.md`, `.delivery/initiatives/<initiative>/design-system.md` and `.delivery/personas/` where they exist.

No sprint log is no reason to stop: a team's sprint is the items that carry one `declared_at` in the tracker.

## The rule this skill exists under

The work was run by something else, which reported its own results, and a runner optimises for finishing. So this review checks the acceptance criteria **against the code as it now exists**. Where the report and the code disagree, the code wins, and the disagreement is itself a finding: believe less of that runner's next report.

Where the runner used its own task IDs rather than `FR-n` (superpowers does), use the ID mapping recorded in the scope package to trace results back to requirements. A criterion nobody can trace to a task is a criterion nobody verified.

## Run

**1. Verify acceptance criteria independently.** Delegate to `delivery:qa-strategist` (via the Agent tool; if subagents are unavailable, adopt the persona from `${CLAUDE_PLUGIN_ROOT}/agents/`). Read the criteria first, then check each against the current code — not against the sprint log. Every criterion gets met / not-met / partially-met with concrete evidence: the test that covers it, or the behavior observed. For a story bead, a criterion counts as met on the customer surface only with its evidence row (`node ${CLAUDE_PLUGIN_ROOT}/scripts/evidence.js list <bead>`): a pass on the surface in `surface.json`, on the deployed sha, by a role other than the author. Cite the `ev-` ids; a criterion without one is not met, whatever the code says.

For any criterion a real user would see or get back (a page, a CLI's real output, a TUI's rendered state), `delivery:qa-strategist`'s standing rule for verifying a user-facing claim applies in full, whether or not the work was checked before: the channel its own file requires for that surface, or an honest "unable to be checked", and for a visual "met" a `design-system.md` `Rule ID` or a plain statement that none exists.

**2. If the product is itself installed by others** (a plugin, a package), check in the current state that the release was made at a new version and holds this sprint's work. A fix nobody can install is **not accepted**, and a claim nobody could check says so.

**3. Run the test suite** and report the real output. A sprint that claimed green and is now red is the single most important thing this review can catch. In a delivery team the Delivery Manager runs no product code: the independent reviewer, or a Builder asked for it, runs the suite on the commit under review and the review quotes its output; a result reported without that output is not evidence.

**4. Check design system conformance.** Where a design system exists, delegate to `delivery:design-lead`: which tokens were used, which were bypassed with hardcoded values, which component states are missing, which contrast rules fail. Report file paths, not impressions.

**5. Check the persona journeys.** This is the question that matters most and the one story-level criteria cannot answer: *can a persona now complete a journey end to end and get value?* Delegate to `delivery:persona-simulator` for each persona whose journey this sprint was meant to enable, walking the **now-real** implementation. Label the output synthetic, as always.

A sprint where every story passed but no persona can complete a journey has delivered nothing usable, and only this check will tell you.

**5a. Is it worth using?** For each area this sprint changed, fill a usefulness card (`${CLAUDE_PLUGIN_ROOT}/references/usefulness.md`): one named user and job, the six criteria each with its evidence grade, never summed. The team's own checks, the Reality Checker's included, are Claimed; Seen needs someone outside the team. Write the return check for any area short of Worth using, and compare with the area's previous card: a feature whose Return is still not Solid and Repeated after two return checks backed by logs is a retirement candidate, put to the owner with `node ${CLAUDE_PLUGIN_ROOT}/scripts/map.js retire --by-capability <capability>`, or, where the product has no list of capabilities (the command says so), `map.js retire <feature-id>`, which answers by file (see the reference; no logs means instrument first). Cards go in the review record beside the verdict.

**6. Reconcile against the stage promise.** `prioritization.md` said what this stage would deliver and which personas it would serve. Compare what was promised to what is now true. Name any silent scope drop.

**7. Challenge the result.** Delegate to `delivery:feature-critic` (read-only) with the question: *what would make this acceptance verdict wrong?* Missing evidence, criteria passing on a technicality, tests asserting implementation rather than behavior.

## Verdict

State one of:

- **Accepted** — all criteria met with evidence, tests green, persona journeys work
- **Accepted with debt** — criteria met, but named issues are being carried forward, each recorded as a finding
- **Not accepted** — criteria unmet, journeys broken, or ship-readiness failed (stale branch merged, a required version bump missing, a claim resting on unverifiable-from-here evidence); state exactly what and what it would take

Do not soften this. A sprint review that never returns "not accepted" is not a gate, and everything downstream will be planned on a false baseline.

## Look back

In a team, `node ${CLAUDE_PLUGIN_ROOT}/scripts/review.js look-back` prints a text for a new subagent, which did none of the work. The next sprint is declared after it, or after the owner's Yes to skip it. How to look:

- **The owner first.** Where did they correct, repeat themselves or ask why? Each time teaches something: it becomes a change, or a reason why not.
- **Read what happened, not what was reported**: records, transcripts, the code. Compare what was promised with what exists.
- **Doubt the conclusion, your own first.** What would have to be true for it to be wrong? Look for that.
- **Try to prove one pass wrong**: the item whose pass matters most to the owner. Open the change itself, work through what it does on one real case of theirs, at real size, and compare with the truth. A note that it passed, or that names a remaining fault, is where you start, not the answer.
- **Say where the time went**: from the recorded times, the longest wait, what it waited for, and what would have avoided it.
- **Could this check have failed?** One that cannot fail proves nothing. Was it tried where the team works, and at the size of real use?
- **A fault that came back** needs another method, not another repair.
- **Say what you got wrong**, and what rests on one case.

Keep at most three lessons; none is a valid result. Prefer a check that makes the fault impossible, then a default, then a line in a role's brief, then a note. A lesson never weakens a check. Budget, scope, models, permissions and the owner's stops change on the owner's word only: hand those back as questions.

Then update what the sprint proved wrong: stories, estimates (and in which direction), assumptions in the PRD, architecture or personas, and what simulation missed.

## Write

Write to `.delivery/sprints/<n>-<slug>-review.md` using `${CLAUDE_PLUGIN_ROOT}/templates/sprint-review.md`. Record carried debt and invalidated assumptions as findings in `.delivery/reviews/` with status `open`, so `/delivery:status` keeps surfacing them until they are resolved or explicitly rejected.

## Writing, then revising

**Budget: 600 words target, 1000 hard cap** (excludes code, YAML and data tables). Compose, measure and revise as *Writing, then revising* in the conventions says.

## Hand off

Lead with the verdict and the persona-journey result. Then state what must be updated before the next sprint — invalidated assumptions in the PRD or architecture, stories that need rewriting, estimates that need recalibrating.

Next step: `/delivery:sprint` for the next wave if accepted, or the specific repair the verdict named.

---
description: The feature map. Before code, show what a product ships (its features, derived from the code and declared by the team) and what a change reaches from the feature's point of view — the blast radius of a story, a list of files or a commit range, with the chain of files and file:line evidence for every step, the hubs it touches and what the map cannot see. Also the list of capabilities (what the product does, in the owner's words) and which of them a change touches. Use when writing or sizing a story, before a refactor or a removal, when a change broke something unexpected, or when asked "what does this touch".
argument-hint: "[capabilities | impact --by-capability ... | relations | features | impact <paths> | impact --story <file> | impact --diff <base> [<head>] | blind]"
---

# The feature map

> **Context integrity.** This skill's full text must be in context while you execute
> it. Compaction keeps only a budgeted slice of invoked skills, and a long pipeline
> session exceeds that budget — so if this text was compacted away, or this session
> resumed mid-phase, re-invoke the skill with the Skill tool before acting. A phase
> run from a summary of its skill is how a Narrated artifact happens.

The owner's ask: "a feature to code map helping understanding blast radius from feature point of
view before hitting the code". Every answer comes from `scripts/map.js`, read from git at one
40-hex commit, and names that commit. Quote it; never restate a reach from memory. With no commit named it
refuses a folder that is behind its main, as last fetched: bring the folder up to date, or ask with `--at <ref>`.

## What a feature is

- **Derived**: a Claude Code plugin's skills, agents, commands, role briefs and each hook event (anchored
  at the scripts it runs); a package's command-line entry points (`package.json` `bin`, pyproject
  `[project.scripts]`); and a product's own entry points: web routes (`@app.get(...)`, `@router.post(...)`,
  `app.get('/x', ...)`, one feature per file), MCP tools (`Tool("name", ...)`, `server.tool("name", ...)`),
  serverless functions (`vercel.json` and its `api/` files) and CI workflows (`.github/workflows/*.yml`).
  Test files never count as the product's entry points.
- **Declared**: what the team names in `.delivery/features.json`, for any project in any language:
  `{"features": [{"id": "checkout", "name": "Checkout", "anchors": ["src/checkout/**", "api/pay.py"]}]}`.
  An anchor is the file a user's path starts from. One that matches nothing is listed as dangling.
- A declared feature may name its **check**, any command run from the repository root:
  `"check": "npm run test:checkout"`. When a change affects the feature, the reviewer's test run runs it
  and the merge gate refuses until the review records it passing. A pull request that leaves an affected feature without a check is
  refused unless the owner's record waives it (`/delivery:stories` step 3b).
  Every check is run when the change edits the register or has a file no feature accounts for.
  Tests, and a plugin's evaluations folder that nothing it ships uses, affect no feature by themselves. The reviewer's
  run and the review record name the checks that were not run, and why.

If `features` lists no declared features for a product whose users do not start from a plugin or a
bin, declare them first: a map with no features reaches nothing. The Product Manager owns the
register, because naming what the product ships is a product decision.

## Commands

- `node ${CLAUDE_PLUGIN_ROOT}/scripts/map.js features [--at <ref>]` — every feature and its anchors.
- `node ${CLAUDE_PLUGIN_ROOT}/scripts/map.js impact <path>...` — what changing these files reaches.
- `node ${CLAUDE_PLUGIN_ROOT}/scripts/map.js impact --story <story file>` — the paths in the story's
  "Files and modules" table. New files are listed as not in the commit: they reach nothing yet.
- `node ${CLAUDE_PLUGIN_ROOT}/scripts/map.js impact --diff <base> [<head>]` — a commit range, mapped at
  the base it lands on. Use it on a pull request, or to replay a past break.
- `node ${CLAUDE_PLUGIN_ROOT}/scripts/map.js blind` — the files no rule reads, by kind.
- `node ${CLAUDE_PLUGIN_ROOT}/scripts/map.js retire <feature-id>` — what retiring a feature frees: the
  files only it reaches (deletable with it) and the files other features reach too (retire the surface,
  keep the code), with those features named.
- Add `--repo <dir>` for another repository and `--json` for the machine-readable answer.

## By capability

`features` and `impact` above answer by file and by any number of steps. In a product whose files all lead to each
other, that names the same features for every change. The map by capability answers another way. It is information:
no gate reads it, and it does not replace the blast radius a story needs.

**A capability** is one thing the owner can do or rely on, in their words. The team lists them in the same register,
beside `features`, which stays: the ready gate and the feature checks read that key, and where the file exists they
expect it. Paths are patterns from the repository's root:

```json
{ "features": [{ "id": "checkout", "name": "Checkout", "anchors": ["src/checkout/**"] }],
  "draft": "not confirmed yet",
  "capabilities": [{ "id": "checkout", "area": "buy", "name": "You pay for a basket", "anchors": ["src/checkout/**"], "tests": ["test/checkout*"] }],
  "shared": { "anchors": ["src/config.js"], "tests": [] },
  "proving": { "anchors": ["test/helpers/**"], "tests": [] },
  "none": ["README.md", "package-lock.json", ".delivery/**"] }
```

**Or beside the page.** Where the product's repository may not carry the plan's words, the list goes in the PROJECT
repository instead, `.delivery/capabilities.json` next to `.delivery/product-map.md`, and these commands read it by
default. The names are the page's rows, read at each run, so an entry has no `name` and no `area`: only an `id`, what
ties it to its rows, and its files and tests. A row is tied by `cap=<id>` in its comment
(`<!-- items: a, b; cap=checkout -->`; a row with no item: `<!-- items: ; cap=checkout -->`) or by one of the entry's
`items`. The other keys are the same, with paths from the product repository's root.

```json
{ "draft": "not confirmed yet",
  "capabilities": [{ "id": "checkout", "items": ["shop-12"], "anchors": ["src/checkout/**"], "tests": ["test/checkout*"] }],
  "shared": { "anchors": ["src/config.js"], "tests": [] },
  "none": ["README.md"] }
```

Which list is read: `--register <file>`; else the product's own `capabilities` in `.delivery/features.json`; else the
project's file. The project is `--project <root>`; else, for the role that writes the list (the Product Manager), its
own `project/` folder (run `map.js capabilities --check --repo product` from the role folder); else, and for every other role, the project's
own folder, or the one the folder is in. The
product is `--repo`, else the folder. Every answer names the list it read, what folder it came from, whether it is committed, and says
"not checked against this repository" where the two could not be matched. `capabilities` also names the rows with no entry
(`--check` does not fail on them); an entry whose row is not on the page (a `cut` row does not count) and a `cap=` that
names no entry are wrong in the list, and `--check` fails.

`shared` is ground no single capability owns, `proving` is how the product itself is tested, `none` changes no
capability (documents, version files). Two capabilities may claim one file: both are then named. Where one file carries
several, claim functions: `"src/shop.js#offer, main:refund"` (a function, `Class.method`, a tool by its registered name,
or a command or helper inside a long function; `*` for any part). A function somebody names is theirs alone, the rest of
the file is whose the whole file is. `draft` stays until the
Product Manager has confirmed the words with the owner; every answer repeats it. `root` names the folder the list
accounts for, when that is not the folder that holds `.delivery/`.

- `node ${CLAUDE_PLUGIN_ROOT}/scripts/map.js capabilities` — the list, the tests of each, files nobody claims, patterns
  that match nothing, listed tests that use none of their capability's files, and, for information, code where nothing
  we can read names the file or its folder today, with the limits of the search. With `--check` it exits 1 on a file nobody
  claims, a pattern that matches nothing or a mistake in the list. Where the list has the key `unowned`, it also exits 1
  on a new function of shared ground, or a skill, role, agent or hook file, that nothing names; that list only shrinks
  (`--since <commit>`). Claim new code for a capability instead of adding it there.
- `node ${CLAUDE_PLUGIN_ROOT}/scripts/map.js impact --by-capability <path>...` (or `--story`, `--diff`) — first what is
  **certain**, because the change edits it: capabilities changed (with the functions; their own code was edited, meant or
  not, which does not say that they behave differently; a helper edited inside a long function also changes who holds a part
  of that function that calls it), what a role may run (leave for a
  command this change makes; any other change of that list is a change of the lane rule), only their tests changed, named by
  the changed words of a shared brief, shared code, the proving tools. Shared code is printed apart: each
  changed function that no one capability owns (shared ground, or held by several), with who calls it at file and line and
  whose that place is, and before that every capability whose code calls it, each once: where no capability holds a caller,
  its callers are followed until one does, and the capability is named with the function it calls to get there. Above eight
  callers only the places give way to their number, and `--all` prints every one. A caller there is a place to
  read, not a feature that is affected. Then what is **possible**, because it uses what
  was edited: straight, or through shared ground; or because it reads data that the change writes, with the shared name.
  Then, as **no answer** and in no count, what only stands in the same file as a changed dispatcher. Then widely shared data, which too many capabilities use for
  it to tie anybody: a line for each name the change writes, and one closing line for the others that the changed
  capabilities use, of which no write was found in what changed; `--all` lists all with who uses them. Then what was not seen. Of a story or a list of files
  nothing is certain, as it names files and not lines: read "may be changed" and "at most" as they stand, and never tell
  them as what will change. `capabilities: <id>, ...` at a story's head, or `file.js#fn` for a path, says it more closely.
- `node ${CLAUDE_PLUGIN_ROOT}/scripts/map.js relations` — which capability rests on which, and the widely shared data.
- `node ${CLAUDE_PLUGIN_ROOT}/scripts/map.js retire --by-capability <capability-id>` — what taking it out comes to. Only
  running code of something that stays holds a file. A: what goes. B: the lines to edit, by file and line, in texts, tests
  and lists that only name it; one that tells an agent to run it is marked so, as with it gone nobody is told to. Its tests
  of code that stays are apart there: keep them, with the edits shown. C: which capabilities break, and the files that stay until that code is changed. D: plans,
  stories and reviews that name it, counted once, with a plan still open that changes it standing out, and every document
  that names one of its commands. E: what was not
  seen. It deletes nothing and advises no deletion: any file may still be loaded in ways it cannot read.
- `--all` prints every file, `--json` the whole answer, `--project <root>` names the project whose list beside the page
  is read, `--register <file>` reads the list from that file instead.

Reading it: a **possible** one is a question, not a finding. Read the named line and say whether the change alters what
that code relies on; many will not. **Shares data** is a weaker sign than a use, and **in the same file** is none: tell nobody from it that something is affected. It is one step,
by function where that can be told, else by the whole file. Two readings by
hand, twenty merges each: "Changed" named every capability changed on purpose (68 of 68, then 64 of 64), with one known limit: a capability changed only through a function that no capability claims stands under "Uses it, one step", not under "Changed" (read by hand on sixty merges: ten capabilities on three merges, none left out of the answer). It also names some that were
only edited, with no difference in what they do. "Uses it, one step", on this version: for the delivery plugin 62 of 65 real
ties found and 49 of 96 names real, for another product 15 of 17 and 7 of 21. The plugin's figures were read with its capability list as it stood before 0.65.127; the list has since given some capabilities a smaller part of the ready command, which moves a few names between "Changed" and "Uses it, one step" and adds some to the second. It is a list to look at, not a finding. So never say that nothing is affected because it names nothing. "At least" before the count means that some changed file
belongs to nobody. A line of **widely shared data** is no tie and no all-clear: check whether the change alters what that data holds.
The tool does not find a tie through data or settings that no code names, nor one through a file that is loaded while
none of the edited functions is used. Quote **Not seen** with the rest: it says what the answer does not cover, and who names a
changed file or may load it without being told whether it uses it: look at those lines. "This product has no list
of capabilities" means that nothing can be said, never that nothing is affected: write the list first.

## Reading the answer

- Each reached feature has its shortest chain, from the feature's file to the changed file, one
  `file:line -> file (rule)` step per hop. Fewer hops is closer to what the user touches.
- **Reached only through a hub**: features that reach the change only through a shared file a fifth or
  more of the features reach (a config, a core library) are counted apart, with the hub named; `--all`
  lists them. Past two hops, features are counted, not listed, unless `--all`.
- **Hub**: a changed file many features reach. A change there reaches most of the product: say so to the
  Delivery Manager, and size and test it as a change to all of them.
- **Unreached**: a changed file no feature reaches. It is dead code, a feature nobody declared, or a
  reference no rule reads. Find out which before calling the change safe.
- **Blind spots**: files of a kind no rule reads (binary, generated, an unsupported language), and
  references the rules do not understand (a path built at run time, dependency injection). The map
  never claims reach through them. When the blind share matters to a decision, say it in the answer.

## Where it is used

- `/delivery:stories` step 3a: every story carries its blast radius before it is ready.
- Retiring a feature (from MJ's Market Fit and Worth Using):
  1. `map.js retire --by-capability <capability-id>`. Under A, look first at each line marked "check first", and at a
     program somebody may start by hand. Make every edit under B. What C names stays until the code it names is changed. An
     open plan under D is closed or changed with it. In a product without a list of capabilities,
     `map.js retire <feature-id>` answers by file.
  2. Evidence of non-use comes from the product's own logs, never from the map: the feature's users no
     longer return to it over two checks. No logs means instrument the feature first and decide later.
  3. The decision is the owner's and irreversible: put it to them once, with the retire output and
     the evidence, and record it (`/delivery:decision`). Then a story of kind retire deletes the
     files so checked, makes the edits, and its blast radius (`impact --story`) is empty of
     features it does not name.
- After a break: `impact --diff <bad commit>^ <bad commit>` shows what the change reached, to check
  whether the map would have predicted it.

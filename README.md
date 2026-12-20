# ai-augmentation-systems

A Claude Code plugin marketplace for AI augmentation systems — role personas
and phase-gated workflows that carry work from a feature idea through to delivered code.

## Install

The delivery plugin needs [uv](https://docs.astral.sh/uv/getting-started/installation/) on the PATH, next to Node 18 or later, git, `bd` (beads) and Claude Code; `uv --version` should answer ([all prerequisites](plugins/delivery/docs/quickstart.md#prerequisites)).

Run these in a terminal, in the project folder you want the plugin in:

```bash
claude plugin marketplace add colombod/ai-augmentation-systems   # makes the marketplace known to your Claude Code; installs nothing
claude plugin install delivery@ai-augmentation-systems --scope local   # this folder only (recommended)
```

This installs the plugin for this folder only, and only for you: Claude Code records it with the folder's
path in your own plugin list and the folder's `.claude/settings.local.json`, which is not committed, so it is
on in this project and nowhere else. It is the same install the team gives each role folder. Other choices,
each said plainly:

- `claude plugin install delivery@ai-augmentation-systems --scope project`: for this folder, shared with everyone who uses the folder (it is written into the folder's committed `.claude/settings.json`, so whoever clones it gets the plugin too).
- `claude plugin install delivery@ai-augmentation-systems --scope user`: every project on this machine.
- `/plugin install delivery@ai-augmentation-systems`, typed in a Claude Code session: every project on this machine, unless you pick another scope when it asks.

The repository is public: installing needs git and no access grant. Everything
committed or pushed here, beads data included, can be read by anyone.

To enable it automatically for everyone working in a given project, commit this
to that project's `.claude/settings.json`:

```json
{
  "extraKnownMarketplaces": {
    "ai-augmentation-systems": {
      "source": { "source": "github", "repo": "colombod/ai-augmentation-systems" }
    }
  },
  "enabledPlugins": {
    "delivery@ai-augmentation-systems": true
  }
}
```

## Plugins

| Plugin | What it does |
| :-- | :-- |
| [`delivery`](plugins/delivery) | Define the product, contract it, then navigate it to shipped. DEFINE: brief → PRD with MVP staging → architecture (research, personas, persona simulation and design as optional depth). CONTRACT: roadmap → stories with acceptance criteria and derisking spikes. NAVIGATE: materialise → sprint → build → sprint review → realign. An adversarial challenge panel at every gate, and a shipping team of role sessions (Chief of Staff, Product Manager, Delivery Manager, builders, each on the model its work needs) that carries it to shipped product, or a hand-off to your own runner. |
| [`claim-guard`](plugins/claim-guard) | Adversarial claim-verification gate for changesets: harvests explicit and implicit claims, fans 7 lens agents out cold to refute each against the shipped source, and gates merge with a deterministic BLOCK / PASS / INDETERMINATE verdict from a bundled `claim_ledger` MCP tool. |

## Repository layout

```
.claude-plugin/marketplace.json   registry Claude Code reads
plugins/<name>/
  .claude-plugin/plugin.json      plugin manifest
  agents/                         persona subagent definitions
  skills/<name>/SKILL.md          slash commands / workflow phases
  templates/                      artifact templates
```

## Versioning

The marketplace and its plugins version **independently**.

- `.claude-plugin/marketplace.json` → `version` describes the **registry** — bump when the
  set of plugins or the registry's own shape changes, not when a plugin changes.
- `plugins/<name>/.claude-plugin/plugin.json` → `version` describes **that plugin**. This is
  the one that decides whether installed copies pick up your changes.
- The `version` mirrored in the registry's `plugins[]` entry should match the plugin's own.

Bumping both in lockstep works with one plugin and stops meaning anything with two.

## Adding a plugin

1. Create `plugins/<name>/` with a `.claude-plugin/plugin.json` manifest.
2. Add `agents/`, `skills/`, `hooks/` at the **plugin root** — never inside
   `.claude-plugin/`, which holds only the manifest.
3. Register it in the `plugins` array of `.claude-plugin/marketplace.json`, with
   `"source": "./plugins/<name>"` — the explicit relative path, which is what the
   validator accepts.
4. Validate and test before pushing:

```bash
claude plugin validate ./plugins/<name>
claude --plugin-dir ./plugins/<name>
```

Bump the plugin's `version` when you want installed copies to pick up changes —
without an explicit version, every commit counts as a new one.

## License

MIT — see [LICENSE](LICENSE).

# skills/

Source text for the canonical Darius procedure skills used across both Claude Code installs and the
MCP server (see [`docs/v2/architecture.md`](../docs/v2/architecture.md) and
[`docs/v2/cutover.md`](../docs/v2/cutover.md)).

- Each `<name>.md` listed in `PROCEDURE_SKILLS` (`src/cli/skill.ts`) defines the skill
  `darius-<name>`.
- `darius skill install` copies each file to `~/.claude/skills/darius-<name>/SKILL.md` with a
  versioned hash stamp. `darius setup` refreshes stamped files on `darius update`.
- `src/v2/mcp/skills.ts` serves the same files directly over MCP as `darius://skills/<slug>`
  resources and `darius-<slug>` prompts, with zero duplication.
- The generated `darius` skill comes from the command registry (`src/cli/registry.ts`), not this
  directory. The standalone `darius` agent is retired; install and setup remove stamped copies.
- `darius-crystal-compiler/` holds the standalone fast-path helper (`compile.ts`) and contract
  `SKILL.md` outside `src/v2/`.

Edit source files here and ship them in a release. Do not patch installed copies by hand;
`darius skill status` flags them as `edited`.

## Where the tracker lives

`kinds` in `.darius.toml` sets what the darius store owns. With `milestone` in `kinds`, the tracker
tree lives in the store and the checkout has no `.tracker` path. `darius root --json` prints
`{mode, trackerRoot, project, linked}`.

Use tracker-relative paths (`M12-cart/01-api.md`, `worklog/<slug>.md`, `archive/<slug>.md`) with
darius verbs. When reading files directly, take the base path from `trackerRoot` or `absPath`.
Skills that edit tracker files end with a darius verb (such as `darius index --rebuild`) so edits
are recorded.

Git mode (a real `.tracker/` folder in git) is deprecated; `darius onboard` moves it into the store.

Keep prose short, factual, and free of em dashes.

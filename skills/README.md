# skills/

Source text for canonical Darius procedure skills served over MCP (`src/v2/mcp/skills.ts`) and optional local installs (`darius skill install`).

## How skills are delivered

- Each `<name>.md` listed in `PROCEDURE_SKILLS` (`src/cli/skill.ts`) defines `darius-<name>`.
- **v2 MCP (recommended):** `src/v2/mcp/skills.ts` serves every canonical skill on demand as `darius://skills/<slug>` resources, `darius_skills_list` / `darius_skill_get` tools, and `darius-<slug>` prompts with zero local file copying.
- **Local CLI install:** `darius skill install` copies stamped files to `~/.claude/skills/darius-<name>/SKILL.md`, and `darius setup` refreshes stamped copies on `darius update`.
- `darius-crystal-compiler/compile.ts` holds the standalone fast-path helper library outside `src/v2/`.

## Where the tracker lives

- **v2 Control Plane (`darius mcp --remote-only`):** Milestones, specs, checks, and worklogs live in central PostgreSQL 17. Workspace slugs are inferred from `.darius.toml` (`project = "..."`) or `DARIUS_PROJECT`. Local v1 writes fail closed with `remote_only_mode`.
- **Legacy v1 local mode:** When `milestone` is listed in `.darius.toml` `kinds`, the tracker lives in the local darius store (`darius root --json` prints `{mode, trackerRoot, project, linked}`). Git mode (`.tracker/` in git) is deprecated; migrate to v2 via `darius v2 push-tracker`.

Keep prose short, factual, and free of em dashes.

# Workspace Marker (`.darius.toml`)

A `.darius.toml` file at the root of a git repository identifies that repository as a Darius workspace.

## Minimal v2 marker

```toml
v = 3
project = "my-app"
icon = "🧭"
```

| Key | Required | Purpose |
|---|---|---|
| `v` | Yes | Marker format version (`3`). |
| `project` | Yes | Canonical workspace slug (`[a-z0-9][a-z0-9._-]{0,63}`, never starting with `ws_`). |
| `icon` | No | Emoji or icon identifier imported by `darius v2 push-tracker`. |

## What reads `.darius.toml` in v2

- **Machine Workers (`DARIUS_WORKER_REPO_ROOTS`):** Scans directories for `.darius.toml` to advertise matching `project` slugs for workspace routing (`src/v2/worker/repos.ts`).
- **MCP (`darius mcp --remote-only`):** Infers the target `workspace` slug automatically from `.darius.toml` when no explicit `workspace` argument or `DARIUS_PROJECT` env var is set.
- **CLI helpers (`darius vault push`, `darius v2 push-tracker`, `darius v2 export-markdown`):** Infers the workspace slug from the current checkout.

## Sandbox immutability

Task Djinns cannot edit `.darius.toml` inside worker sandboxes (`src/v2/worker/worktree.ts`).

In Darius v2, scheduled jobs, prompts, spend caps, and allowed URLs live in the Control Plane PostgreSQL database rather than `[rituals.*]` or `[policies.*]` sections in `.darius.toml`. Run `darius marker --help` if you still maintain a legacy local v1 marker.

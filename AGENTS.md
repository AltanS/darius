# AGENTS.md: working agreement for this repo

**darius** (public repo `AltanS/darius`) is a workflow scheduler, speakable durable Djinn platform,
and project tracker for agent-driven work.

The repo has two coexisting layers:

- **v2 platform (`src/v2/`, `sql/v2/`):** PostgreSQL 17 Control Plane, Machine Workers, Pi
  multi-provider runtime, fail-closed model routing, `darius console`, DuckDB memory, MCP server
  and events, Collie Wire v2 bridge, and `/v2/ui`. See
  [`docs/v2/architecture.md`](docs/v2/architecture.md),
  [`docs/v2/bay-deploy.md`](docs/v2/bay-deploy.md), and
  [`docs/v2/cutover.md`](docs/v2/cutover.md).
- **v1 CLI and store (`src/cli/`, `src/core/`, `src/runner/`, `src/web/`, `web/`, and frozen
  `src/legacy/`):** S3-synced project tracker and unattended ritual runner. Keep legacy code
  intact and backwards compatible until the operator approves cutover per
  [`docs/v2/cutover.md`](docs/v2/cutover.md).

## Key docs to keep true

- **v2 changes:** read [`docs/v2/architecture.md`](docs/v2/architecture.md) first. Update
  `docs/v2/architecture.md`, `docs/v2/bay-deploy.md`, or `docs/v2/cutover.md` in the same commit
  only when v2 architecture, trust boundaries, deployment contracts, or cutover steps change. Do
  not duplicate code-derivable routes, schema columns, tool counts, or CLI flags in docs.
- **v1 changes:** read [`docs/concept.md`](docs/concept.md) first. Update it in the same commit
  when departing from a recorded v1 decision.
- **Domain terms:** update [`docs/glossary.md`](docs/glossary.md) in the same commit when a domain
  term or visible UI word changes (`test/web-look.test.ts` checks web terms against it).
- **v1 UI atoms:** render rituals, vigils, candles, findings, runs, machines, and workspaces in
  `web/` through `web/app/components/atoms`. Do not hand-draw them. See
  [`docs/ui-atoms.md`](docs/ui-atoms.md).
- **Status and history:** track shipped vs open items in [`docs/backlog.md`](docs/backlog.md) and
  per-release history in [`CHANGELOG.md`](CHANGELOG.md). `scripts/acceptance.sh` proves a v1 host
  install.

## v2 subsystem map

Inspect the directories below directly for current routes, tools, files, and migrations. Keep only
non-obvious invariants here.

| Path | Responsibility and invariants |
| --- | --- |
| `src/v2/control-plane/` (`src/v2/main.ts`, `server.ts`, `migrate.ts`) | PG17 operational store, fail-closed tailnet and scoped Bearer auth (`read`, `order`, human-only `approve`), AES-256-GCM key vault, single-dispatch scheduler, worker WebSocket hub, device-split approval handoffs, single-use Bay write executor, and model routing/live discovery. |
| `sql/v2/` | Numbered PostgreSQL migrations plus `duckdb_views.sql`. **Never edit an applied numbered migration.** `applyMigrations` verifies SHA-256 digests in `schema_migrations`; add a new numbered migration instead. |
| `src/v2/worker/` | Worker daemon, sandbox drivers (`oci-driver.ts`, `microvm-driver.ts`), capability proxy, worktree/repo discovery, and Pi runtime. **Workers never self-schedule, never hold raw LLM provider keys** (turns proxy through the Control Plane with attempt fencing), and match sandbox drivers fail-closed. |
| `src/v2/console/` (`src/cli/console.ts`, `pair.ts`, `vault.ts`, `src/v2/qr.ts`, `handoff-client.ts`) | Interactive TUI, ANSI-free `--exec` mode, and QR approval handoffs. Fleet state lives on the Control Plane; local hosts store only a pointer and `0o600` local secrets. |
| `src/v2/memory/` | Lossless Hive-partitioned Parquet/NDJSON event sink (optional S3 flush) and read-only workspace-scoped DuckDB SQL enforcing two-zone (`trusted` vs `untrusted`) provenance. |
| `src/v2/mcp/` (`src/cli/mcp.ts`) | Zero-dependency JSON-RPC 2.0 MCP server shared by Streamable HTTP (`/v2/mcp`) and stdio (`darius mcp`), serving `skills/*.md` directly. **Strictly capped at `order` scope; human-only `approve` actions are never exposed over MCP.** |
| `src/v2/collie/` | Wire v2 bridge syncing Djinns, workspace avatars, cards, and steering. |
| `src/v2/web/` | Self-hosted Lut Gholein `/v2/ui` dashboard (zero CDN, zero-inline CSP, SSE refresh). |
| `src/v2/tracker/` | Lossless `.tracker/` import, parity checks, markdown export, and remote batch push. |
| `src/v2/contracts/` | Shared API, event, console, MCP event, Collie wire, sandbox, and worker WebSocket schemas. |

## Build and runtime rules

- **No build step and no compiled CLI binary.** `bin/darius` execs `scripts/run.sh cli`, which runs
  `src/cli.ts` directly. Do not ship a `bun build --compile` binary.
- **Support Bun and Node >= 22.6.** Put every runtime difference in `src/runtime.ts`; no `Bun.*`
  or Node-only global may appear elsewhere in `src/`. Keep `erasableSyntaxOnly` satisfied (no
  enums, namespaces, or constructor parameter properties). Check both runtimes:
  `DARIUS_RUNTIME=node ./bin/darius --version` and `DARIUS_RUNTIME=bun ./bin/darius --version`.
- **Zero runtime dependencies.** Use hand-rolled SigV4 over `fetch`, plain RFC 6455 over
  `node:http`, built-in `fetch`, markdown/JSONL files, and plain ANSI. Adding a runtime dependency
  needs a design update first. Packages in `web/` are build-time only and bundle into `web/build/`.
- **Nix is additive.** `flake.nix` and `nix/` package the same source with no build step; the dev
  shell stays. Changes to `nix/`, `systemd/`, `scripts/run.sh`, or `src/cli/setup.ts` need
  `nix flake check` on a Nix host (sandbox has no `/usr/bin/env`; use full paths in test shebangs).
- **Never write a `/nix/store` path into persistent files** (units, links, configs). Use a profile
  path (`src/core/unit-path.ts`).
- **v1 web app (`web/`) is the only build step.** After changing any input in `WEB_INPUTS`
  (`web/source-hash.ts`), run `bun run web:build` and commit `web/build/` with the source
  (`test/web-build.test.ts` fails on a stale build). Keep host-specific values in
  `~/.config/darius/{web,next}.env`. `web/` reads darius only through `WebContext`, uses
  `import type` for `src/`, and bans `dangerouslySetInnerHTML`.

## Verification gates

All relevant gates must pass before a change is ready:

- **`bun run check`:** runs `oxlint --max-warnings 0` (including vendored anti-slop rules in
  `tools/oxlint/`), TypeScript 7 strict typechecks, and `scripts/test.sh` under Node and Bun. Tests
  must stay isolated in throwaway dirs and never touch `~/.local/share/darius`, real buckets, herdr,
  or the real tailnet.
- **`bun run test:legacy`:** Vitest suite for frozen `src/legacy/`.
- **Targeted v2 tests:** `node --test test/v2-*.test.ts`.
- **Public docs leak check:** `python3 scripts/build_docs_site.py --check-leaks --out site`.
- **Deploy manifest (when changed):** `bay toml validate deploy/bay.toml.example --json`.

## Backwards compatibility: MANDATORY

Legacy `tracker` callers include skills, hooks, sweep scripts, and project instructions. Keep
legacy v0/v1 behavior intact until cutover is approved per [`docs/v2/cutover.md`](docs/v2/cutover.md):

- Never rename or remove an existing `--json` field from the legacy CLI. Adding fields is allowed.
- Keep probe exit codes: `0` ok, `1` refused or failed, `2` usage, `3` inconclusive environment.
- One writer per kind. Native store code writes only kinds listed in `.darius.toml` `kinds`
  (default `["ritual"]`). `src/legacy/` writes the rest under `.tracker/`, or under
  `DARIUS_TRACKER_ROOT` when `milestone` is in `kinds`.
- **Store mode has no `.tracker` link.** Resolve the tree through `src/core/tracker-root.ts`
  (native) and `src/legacy/lib/tracker-root.ts` (legacy). Never walk up for `.tracker` in store
  mode or edit `.gitignore`.
- **`src/legacy/` is frozen.** Do not change its carve-outs; keep `bun run test:legacy` green.

## Versioning: MANDATORY

Keep `package.json`, `src/version.ts`, and the newest `## [x.y.z]` heading in `CHANGELOG.md` in
sync before committing any change under `src/`, `scripts/`, `bin/`, or `plugin/`:

1. Bump PATCH (fix), MINOR (additive feature), or MAJOR (operator action required).
2. Add a dated `CHANGELOG.md` entry (`Added` / `Changed` / `Fixed`), one line per change.
3. Run `scripts/check-version.sh`; it must print `✓`.

Doc-only changes skip version bumps. Tag shipped releases with
`git tag -a vX.Y.Z -m "darius X.Y.Z" && git push --follow-tags`.

## Public-repo hygiene and prose

- **`AltanS/darius` is public.** Never put private fleet names, real host names, tailnet domains,
  or secrets in code, docs, tests, or deploy templates. Use generic examples only
  (`workstation-1`, `laptop-1`, `darius.example.internal`, `example-fleet`).
- **Prose:** write plain, short sentences in active voice, with zero em dashes and no marketing
  words.

# AGENTS.md: working agreement for this repo

**darius** (public repo `AltanS/darius`) is a workflow scheduler, speakable durable Djinn platform,
and project tracker for agent-driven work.

The repo currently contains two coexisting layers:

- **v2 platform (`src/v2/`, `sql/v2/`):** the PostgreSQL 17 Control Plane, Machine Workers, Pi
  multi-provider runtime, fail-closed model routing, live `/v2/models` discovery, interactive
  `darius console`, DuckDB memory, SEP-3415 MCP Events, Collie Wire v2 bridge, and `/v2/ui`
  Automation Dashboard. See [`docs/v2/architecture.md`](docs/v2/architecture.md),
  [`docs/v2/bay-deploy.md`](docs/v2/bay-deploy.md), and [`docs/v2/cutover.md`](docs/v2/cutover.md).
- **v1 CLI and store (`src/cli/`, `src/core/`, `src/runner/`, `src/web/`, `web/`, and frozen
  `src/legacy/`):** the S3-synced project tracker and unattended ritual runner that replaced the
  legacy `tracker` plugin. Legacy v0/v1 code stays intact and backwards compatible until the
  operator explicitly approves cutover per [`docs/v2/cutover.md`](docs/v2/cutover.md).

## Key docs to keep true

- **Read [`docs/v2/architecture.md`](docs/v2/architecture.md) before changing v2 subsystems.**
  Update `docs/v2/architecture.md`, `docs/v2/bay-deploy.md`, or `docs/v2/cutover.md` in the same
  commit when v2 routes, tables, env vars, or slash commands change.
- **Read [`docs/concept.md`](docs/concept.md) before changing v1 behavior.** It is the v1 decision
  record for the domain model, storage and sync, unattended runner, and compatibility router.
  Update it in the same commit when departing from a recorded v1 decision.
- **Keep [`docs/glossary.md`](docs/glossary.md) true.** Any change to a domain term or a visible
  word in the CLI or web app updates the glossary in the same commit (`test/web-look.test.ts`
  checks web terms against `docs/glossary.md`).
- **Use UI atoms in the v1 web app.** A page in `web/` shows a ritual, vigil, candle, finding, run,
  machine, or workspace through `web/app/components/atoms`. Do not hand-draw them. See
  [`docs/ui-atoms.md`](docs/ui-atoms.md).
- **Track shipped vs open items in [`docs/backlog.md`](docs/backlog.md).** Per-release history
  lives in [`CHANGELOG.md`](CHANGELOG.md). `scripts/acceptance.sh` proves a v1 host install.

## v2 Platform map

- **Control Plane (`src/v2/main.ts`, `src/v2/server.ts`, `src/v2/migrate.ts`, `src/v2/control-plane/`):**
  PostgreSQL 17 operational store (`pg-store.ts`), fail-closed tailnet (`X-Tailnet-Device` checked
  against `PROXY_IPS`, `ALLOWED_HOSTS`, `ALLOWED_DEVICES`) and scoped Bearer token auth (`read`,
  `order`, human-only `approve`), AES-256-GCM workspace key vault (`VAULT_MASTER_KEY_HEX`), central
  single-dispatch scheduler (`idempotencyKey = job:<id>:<nextDueAt>`, three-strike auto-block
  lighting `job-blocked:<slug>`), and worker WebSocket hub (`/v2/ws/worker`, `GET /v2/workers`,
  25-second heartbeats).
- **SQL migrations (`sql/v2/`):** `001_initial.sql`, `002_store_persistence_columns.sql`,
  `003_model_routing.sql`, `004_worker_repos.sql`, `005_m4_autonomous_membrane.sql`, and
  `006_job_instructions.sql`, plus `duckdb_views.sql`. Never edit an already-applied numbered
  migration file: `applyMigrations` records and verifies SHA-256 digests in `schema_migrations`.
  Add a new numbered migration instead.
- **Fail-closed model routing and live discovery (`src/v2/control-plane/model-routing.ts`,
  `model-catalog.ts`):** neutral tiers (`fast`, `balanced`, `deep`, `default`), strict concrete
  vendor pins with optional OpenRouter proxy, `missing-key:<provider>` Candles on missing keys,
  human-approved `trusted` remaps (`workspace_model_overrides`,
  `GET`/`POST`/`DELETE /v2/workspaces/:ws/model-overrides`,
  `POST /v2/workspaces/:ws/model-resolve`), and server-side live discovery (`GET /v2/models`,
  10-minute TTL + single-flight cache, background prefetch on `POST /v2/keys`).
- **Machine Workers and Pi runtime (`src/v2/worker/`):** `main.ts`, `daemon.ts`, `oci-driver.ts`
  (rootless `podman`), `microvm-driver.ts` (opt-in NixOS `microvm.nix`), `capability-proxy.ts`,
  `worktree.ts`, `ws-client.ts`, `pi-runtime.ts`, and `providers.ts` (`anthropic`, `gemini`,
  `openai`, `openrouter`). Workers never self-schedule, never hold raw LLM provider keys (model
  turns proxy through `POST /v2/worker/llm-step` with attempt fencing), enforce fail-closed driver
  matching and symlink-safe file tools, and advertise discovered local repos for repo-affinity
  routing.
- **Interactive `darius console` (`src/cli/console.ts`, `src/v2/console/`):** slash commands (`/`,
  `/status`, `/auth`, `/model`, `/db`, `/backup`, `/djinn`, `/candles`, `/memory`, `/workspaces` or
  `/ws`, `/workers`, `/help`, `/quit`), masked TTY secret paste, live model pickers, plain-text
  Master Djinn chat, and ANSI-free `--exec` mode for agents and scripts. Global fleet state lives
  on the Control Plane; each machine keeps only a local pointer (`v2-console.json`) and separate
  `0o600` local secret storage (`v2-secrets.json`).
- **DuckDB memory (`src/v2/memory/`):** lossless Hive-partitioned Parquet/NDJSON event sink
  (`event-sink.ts`, `GET /v2/memory/sink-status`, `POST /v2/memory/flush`, periodic S3 flush when
  `DARIUS_S3_*` is set) and read-only workspace-scoped SQL (`POST /v2/memory/query`, Pi
  `query_memory` tool) over `v_workspace_events`, `v_trusted_rulings`, `v_lit_candles`,
  `v_recent_findings`, and `v_vigil_latest`, enforcing two-zone (`trusted` vs `untrusted`)
  provenance.
- **MCP Server and SEP-3415 MCP Events (`src/v2/mcp/`, `src/cli/mcp.ts`, `src/v2/control-plane/mcp-events-hub.ts`, `src/v2/contracts/mcp-events.ts`):**
  zero-dependency JSON-RPC 2.0 MCP server shared across remote Streamable HTTP (`POST /v2/mcp`) and local stdio (`darius mcp [--project <name>] [--url <url>] [--cwd <dir>] [--remote-only]`), exposing 43 read/order tools (including `darius_jobs_list`, `darius_job_upsert`, `darius_memory_flush`, `darius_skills_list`, `darius_skill_get`, and `darius_v2_push_tracker`), MCP Resources (`darius://skills/<slug>`), and MCP Prompts (`migrate-v1-to-v2`, `work-loop`, `triage-candles`, `umbrella-discovery`, `crystal-compile`, `darius-<slug>`), strictly capped at `order` scope with human-only `approve` refusals. Outbound SEP-3415 event routes live at `/v2/mcp/events/list`, `/poll`, `/subscribe`, `/stream` (SSE), and human-approved cross-workspace `/route` edges (`mcp_event_edges`).
- **Collie Wire v2 bridge (`src/v2/collie/`):** binary-framed Wire v2 client syncing Djinns,
  workspace avatars, Hill Candle/approval cards with first-answer-wins parity, and live steering.
- **Lut Gholein Automation Dashboard (`/v2/ui`, `src/v2/web/`):** self-hosted Lut Gholein web UI
  (dark sandstone + Papyrus light themes, self-hosted Cinzel `.woff2`, square corners, 16x16 glyphs,
  distinct-shape `StateMark`s, zero-inline CSP, SSE live refresh) serving Fleet Overview (`/v2/ui`),
  Djinns (`/v2/ui/djinns`), Workers & Jobs (`/v2/ui/workers`), Models & Keys (`/v2/ui/settings/models`),
  Memory Explorer (`/v2/ui/memory`), Workspace Desk (`/v2/ui/w/:ws`), Milestone Detail
  (`/v2/ui/w/:ws/milestones/:slug`), and global `/` and `Cmd+K` Milestone Finder.
- **Tracker migration (`src/v2/tracker/`):** lossless tree import (`importTrackerTree`), parity
  checks (`verifyTrackerMigrationParity`), markdown export (`exportTrackerSnapshotMarkdown`), and
  remote HTTP batch push (`pushTrackerTreeToControlPlane`).

## Build and runtime rules

- **No build step and no compiled binary for the CLI.** `bin/darius` resolves its symlink chain and
  execs `scripts/run.sh cli`, which runs `src/cli.ts` directly. `bun build --compile` staples the
  whole runtime onto the bundle (91 MB for kilobytes of code). Do not ship one.
- **Both runtimes are supported and both must keep working.** Bun is preferred, Node >= 22.6
  otherwise. Two rules keep that true:
  1. Every runtime difference goes in `src/runtime.ts`. No `Bun.*` or Node-only global may appear
     anywhere else in `src/`.
  2. `erasableSyntaxOnly` is on because Node strips types rather than compiling them. Do not use
     enums, namespaces, or constructor parameter properties.
  Check both: `DARIUS_RUNTIME=node ./bin/darius --version` and
  `DARIUS_RUNTIME=bun ./bin/darius --version`.
- **Zero runtime dependencies.** The S3 client is hand-rolled SigV4 over `fetch`, the v2 worker
  WebSocket server is plain RFC 6455 over `node:http`, provider adapters use built-in `fetch`, v1
  storage is markdown and JSONL files, and the TUIs are plain ANSI. Adding a runtime dependency
  needs a design update first. The `web/` app's packages are build-time only: they bundle into
  `web/build/`, and the CLI never loads them.
- **Nix is additive.** `flake.nix` and `nix/` package the same source with no build step. Since
  0.17.0 hosts install the app (`scripts/install.sh`, `darius update`), not the Nix package; the
  package, module, and VM test go in 1.0.0, and the dev shell stays. A change to `nix/`,
  `systemd/`, `scripts/run.sh`, or `src/cli/setup.ts` also needs `nix flake check` on a Nix host.
  It runs the suite in the build sandbox (no `/usr/bin/env`, multi-call coreutils: write test
  shebangs with a full path) and a NixOS VM test that runs every timer unit for a home-manager
  install and a checkout.
- **Never write a `/nix/store` path into anything that outlives a process** (a unit file, a link,
  or config). Garbage collection deletes it. Use a profile path. `src/core/unit-path.ts` drops
  store paths for this reason.
- **The v1 web app (`web/`) is the one build step, and it runs on the dev machine only.** `web/`
  has its own `package.json`, `bun.lock`, and `node_modules` (`cd web && bun install`). After any
  change to a build input (`web/app`, `web/server`, `web/public`, the web configs, or
  `src/web/api.ts`; the list is `WEB_INPUTS` in `web/source-hash.ts`), run `bun run web:build` and
  commit `web/build/` with the source. The build typechecks the app first. `test/web-build.test.ts`
  fails on a stale build.
  The two v1 web lanes (stable on port 4747, next on 4748) and their make targets live in the
  private workspace repo, not here. Host-specific values (public URL, proxy, devices) live in
  `~/.config/darius/{web,next}.env`, never in this repo. `bun run web:dev` runs the dev server in
  the foreground (port 5747).
  The `web/` app reads darius only through `WebContext`, imports `src/` with `import type` only,
  and never renders store text as HTML (`dangerouslySetInnerHTML` is banned).

## Verification gates

All gates must pass before a change is ready:

- **`bun run check`:** runs `bun run lint && bun x tsc --noEmit && bun x tsc -p src/legacy && bun run test`.
  - Lint uses `oxlint 1.78` plus the vendored anti-slop rules in `tools/oxlint/` at
    `--max-warnings 0`.
  - Typecheck uses TypeScript 7 strict with `noUncheckedIndexedAccess` and `noUnused*`.
  - Tests use Node's built-in runner (`node:test`). `scripts/test.sh` points `DARIUS_STATE_DIR` and
    `DARIUS_CONFIG_DIR` at a throwaway directory, sets `DARIUS_HERDR` and `DARIUS_TAILSCALE` to
    missing files, and runs the CLI under both Node and Bun. A test must never read or write the
    operator's real `~/.local/share/darius` store, reach a real bucket, touch a live herdr, or
    query the real tailnet.
- **`bun run test:legacy`:** runs the Vitest suite for the frozen `src/legacy/` engine.
- **Targeted v2 suites:** run `node --test test/v2-*.test.ts` (including `test/v2-docs-site.test.ts`,
  `test/v2-collie-bay-contracts.test.ts`, `test/v2-console.test.ts`, and
  `test/v2-model-routing.test.ts`).
- **Public docs leak check and static site build:** run
  `python3 scripts/build_docs_site.py --check-leaks --out site`.
- **Bay manifest check (when changing deploy templates):** run
  `bay toml validate deploy/bay.toml.example --json`.

## Backwards compatibility: MANDATORY

The legacy `tracker` CLI is called from Claude Code skills and hooks, unattended sweep scripts, and
project instruction files. Legacy v0/v1 code stays intact until the operator approves cutover per
[`docs/v2/cutover.md`](docs/v2/cutover.md). Rules for legacy verbs:

- Never rename or remove a `--json` field that the legacy CLI emits. Adding new fields is allowed.
- Exit codes follow the probe contract: `0` ok, `1` refused or failed, `2` usage, `3` inconclusive
  environment.
- Each kind has one writer module per project. The marker's `kinds` says which kinds the store owns
  (default `["ritual"]`). Native store code writes only kinds listed in `kinds`. Kinds outside it
  are written by `src/legacy/` only, and only under `.tracker/` in the checkout. When a project's
  marker lists `milestone`, the legacy engine writes only the store's working copy handed to it in
  `DARIUS_TRACKER_ROOT` (with the checkout in `DARIUS_CHECKOUT_ROOT`), native code records and
  applies file versions, and nothing is written to git. Otherwise native code never writes
  `.tracker/` files, and the legacy tree never writes the store.
- **Store mode has no `.tracker` link** (0.78.0, operator ruling 2026-10-08). darius never creates
  or reads a `.tracker` path in a store-mode checkout. One resolver finds the tree from the marker:
  `src/core/tracker-root.ts` for native code and `src/legacy/lib/tracker-root.ts` for the legacy
  engine. Never add code that walks up for `.tracker` in store mode or derives the checkout as "the
  parent of `.tracker`". The next verb removes an old link into this project's own store tree
  (never a real folder, never a foreign link). darius does not edit `.gitignore`.
- `src/legacy/` is the vendored legacy CLI and is frozen. It has its own oxlint and tsconfig
  carve-outs (dev dependencies only), and `bun run test:legacy` is a required gate next to
  `bun run check`. Milestones, specs, and worklogs stay in `.tracker/` in git unless the marker
  lists `milestone` in `kinds` (0.67.0). `darius onboard` moves a repo; git mode is deprecated.

## Versioning: MANDATORY

SemVer is enforced. The version lives in `package.json` (canonical), `src/version.ts`, and the
newest numbered `## [x.y.z]` heading in `CHANGELOG.md`. Before committing any functional change
(anything under `src/`, `scripts/`, `bin/`, or `plugin/`):

1. Bump all three files to the same version. PATCH: the code now does what it was meant to do.
   MINOR: something new, existing setups untouched. MAJOR: the operator must change something (a
   flag, a config key, or the store format).
2. Add a `CHANGELOG.md` entry under `## [x.y.z] - YYYY-MM-DD` (Added / Changed / Fixed), one line
   per change, with the real date.
3. Run `scripts/check-version.sh`; it must print `✓`.

Doc-only changes do not need a version bump. Tag each shipped release:
`git tag -a vX.Y.Z -m "darius X.Y.Z" && git push --follow-tags`.

## Public-repo hygiene and prose

- **Public repository:** `AltanS/darius` is public. Never write any private fleet name, real host
  name, real domain, or real secret/key in code, docs, tests, or deploy templates. Use generic
  examples only (`workstation-1`, `laptop-1`, `darius.example.internal`, `example-fleet`).
- **Prose:** User-facing strings and docs must use plain, direct, short sentences in active voice,
  with zero em dashes and no marketing words.

# darius v2 Architecture

darius v2 is a workflow scheduler and speakable durable Djinn platform. It runs beside manual engineering sessions, automates scheduled work and checks, and keeps the human operator in full control.

## Six Core Primitives

### 1. Speakable Durable Djinns

Each workspace has one durable **Workspace Master Djinn** (enforced by a unique partial index on `djinns`). The Master Djinn sleeps at zero cost when idle and wakes on schedules, failed checks, inbound events, or operator messages (`POST /v2/djinns/:idOrWorkspace/messages`). It stays responsive to the operator at all times and spawns sandboxed **Task Djinns** (`POST /v2/djinns/:workspace/handoff`) for heavy work.

Task Djinns work on plain `darius/...` git branches. You can hand a manual branch to a Djinn, or check out a Djinn branch, commit a fix, and steer the Djinn through its durable mailbox.

Djinns execute through the multi-provider Pi runtime (`src/v2/worker/pi-runtime.ts`, `src/v2/worker/providers.ts`) supporting `anthropic`, `gemini`, `openai`, and `openrouter`. API keys live encrypted (AES-256-GCM) in Postgres (`workspace_keys`), paired with per-workspace daily spend caps (`workspaces.daily_spend_cap`), per-key monthly budgets (`workspace_keys.monthly_budget_usd`), and per-run turn and USD caps.

### 2. Ephemeral Sandboxes and Capability Proxy

Deterministic checks run first at zero model cost (`checkCommand` in `runPiJob`). Passing checks log an event and close without calling a model.

Sandboxed execution uses a two-driver `SandboxDriver` seam:

- `container` (default): rootless OCI (`podman`) with `--network=none`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, ephemeral tmpfs `/tmp` and `/work/home`, read-only `/nix/store`, and isolated git worktrees with `.git` mounted read-only.
- `microvm` (opt-in): NixOS `microvm.nix` over KVM (`firecracker` or `cloud-hypervisor`) with zero guest network interfaces, read-only `/nix/store` over `virtiofs`, and `vsock` proxy transport.

No sandbox receives host `$HOME`, host sockets, or raw API secrets. Outbound HTTP passes through a host-side **Capability Proxy** (`src/v2/worker/capability-proxy.ts`) that enforces domain and method allowlists, blocks private and metadata IPs (SSRF protection), injects scoped auth headers strictly outside the sandbox, and blocks all mutating methods (`POST`, `PUT`, `PATCH`, `DELETE`) whenever `readsUntrustedExternal` is true.

### 3. Candles (Keyed Decision Bridge)

A **Candle** is one deduplicated decision unit keyed by `(workspace_id, key)` with four states: `lit`, `answered`, `accepted`, and `out`.

The Master Djinn triages issues first. Reversible work inside policy runs quietly. Human judgment, risk acceptance, missing model keys, or policy overrides light a Candle (`POST /v2/candles/light`) across the Automation Dashboard, Collie v2 Hill, `darius console`, and outbound MCP Events (`candle.lit`).

Only a verified human operator (`approve` scope) can `answer`, `accept`, or put `out` a Candle (`POST /v2/candles/action`). Answering or accepting appends a `trusted` event and wakes the owning Djinn immediately.

### 4. Central Postgres and Immutable Event Log with DuckDB

One central PostgreSQL 17 database (`sql/v2/001_initial.sql`, `002_store_persistence_columns.sql`, `003_model_routing.sql`) stores all operational state:

- Fleet and auth: `workspaces`, `workspace_repos`, `workers`, `workspace_keys`, `workspace_model_overrides`, `api_tokens`, `capability_policies`, `spend_ledger`, `mcp_event_edges`.
- Execution and decisions: `djinns`, `djinn_messages`, `jobs`, `runs`, `run_steps`, `candles`, `approvals`, `events`.
- Tracker: `milestones`, `specs`, `spec_deps`, `spec_checks`, `worklog_threads`, `worklog_entries`, `spec_claims`.

The append-only `events` table flushes losslessly (`src/v2/memory/event-sink.ts`) to Hive-partitioned object storage (`<prefix><workspaceId>/dt=<YYYY-MM-DD>/events-<firstSeq>-<lastSeq>.parquet` via DuckDB CLI with ZSTD compression, or `.ndjson` fallback).

Djinns and operators query workspace history via `POST /v2/memory/query` and the Pi `query_memory` tool (`src/v2/memory/pi-tool.ts`) over five canonical read-only views defined in `sql/v2/duckdb_views.sql`: `v_workspace_events`, `v_trusted_rulings`, `v_lit_candles`, `v_recent_findings`, and `v_vigil_latest`. Every event row carries a two-zone trust tag: `trusted` (verified human operator rulings only) or `untrusted` (Djinns, worker turns, and external data, always wrapped as quoted data for models).

### 5. MCP Server and MCP Events (SEP-3415)

darius v2 exposes scoped HTTP and MCP endpoints with three token scopes (`src/v2/contracts/api.ts`):

- `read`: fleet status, workers, models, dashboard, tracker reads, and read-only DuckDB memory queries.
- `order`: Djinn steering, branch handoffs, tracker writes, lighting Candles, and worker WebSocket sessions.
- `approve`: verified human operator only (answering, accepting, or extinguishing Candles, resolving approvals, writing workspaces, vaulted keys, model overrides, and cross-workspace edges).

Outbound SEP-3415 MCP Events (`candle.lit`, `candle.updated`, `vigil.flagged`, `djinn.completed`, `approval.requested`, `workspace.contract_event`) support discovery (`GET /v2/mcp/events/list`), cursor polling (`POST /v2/mcp/events/poll`), subscriptions (`POST /v2/mcp/events/subscribe`), and SSE streaming (`GET /v2/mcp/events/stream`). Cross-workspace event routing (`POST /v2/mcp/events/route`) requires an enabled, human-approved row in `mcp_event_edges`.

### 6. Automation Dashboard, Collie v2, and `darius console`

- **Lut Gholein Automation Dashboard (`/v2/ui`, `src/v2/web/`):** self-hosted, zero-CDN HTML/CSS/JS UI using Darius's Lut Gholein design language (dark sandstone + Papyrus light themes, self-hosted Cinzel `.woff2` fonts, square corners, 16x16 glyphs, distinct-shape `StateMark`s, strict zero-inline CSP, and live SSE refresh notices). Serves Fleet Overview (`GET /v2/ui`), Djinns Desk (`GET /v2/ui/djinns`), Workers & Jobs (`GET /v2/ui/workers`), Models & Keys (`GET /v2/ui/settings/models`), DuckDB Memory Explorer (`GET /v2/ui/memory`), Workspace Desk (`GET /v2/ui/w/:ws` with horizontal tabs), Milestone Detail (`GET /v2/ui/w/:ws/milestones/:slug` with top summary and safe AST Markdown), and global `/` and `Cmd+K` Milestone Finder. Authenticated `GET /` redirects to `/v2/ui`. Human operators can also resolve pending capability approvals via `POST /v2/approvals/:id/resolve`.
- **Collie v2 Bridge (`src/v2/collie/`):** binary-framed Wire v2 client syncing Djinns, workspace avatars, Hill Candle and approval cards with first-answer-wins parity, and live operator steering.
- **`darius console` (`src/cli/console.ts`, `src/v2/console/`):** interactive TUI and scriptable CLI described below.

## Global Control Plane State vs Local Console Pointer

All durable fleet state lives once in the central Control Plane PostgreSQL database: workspaces, vaulted provider API keys, trusted model overrides, Djinns, jobs, runs, Candles, and tracker records. Every operator device sees the same shared state.

Each machine stores only a small local console pointer at `~/.config/darius/v2-console.json` (honoring `DARIUS_CONFIG_DIR` and `XDG_CONFIG_HOME`). That file holds:

- `mode` (`local` or `remote`) and the Control Plane `remoteUrl` (or local Postgres DSN).
- Backup bucket metadata (`bucket`, `endpoint`, `region`, `prefix`, `parquetPrefix`, `remotePrune`).
- Auth mode metadata (`local`, `tailnet`, or `token`) without any secret material.
- That terminal's Djinn chat focus (`activeWorkspace`).

Local secrets (such as a Control Plane bearer token) stay in a separate `0o600` file (`v2-secrets.json`). `validateConsoleConfig` rejects any raw secret pattern before writing `v2-console.json`.

## Central Single-Dispatch Scheduler and Machine Workers

Scheduling runs exclusively in the Control Plane (`tickDueJobs` in `src/v2/control-plane/scheduler.ts`, ticked every 15 seconds by `src/v2/server.ts`). Machine Workers never self-schedule.

- **Idempotent single-worker dispatch:** every due job slot creates at most one run with `idempotencyKey = job:<id>:<nextDueAt>` (enforced by a unique constraint on `runs.idempotency_key`). Connecting multiple workers cannot cause double-runs.
- **Three-strike auto-blocking:** three consecutive runs failing with the same reason (`FAILURE_BLOCK_THRESHOLD = 3`) block the job and light one high-severity Candle (`job-blocked:<slug>`). A passing run resets the streak.
- **Worker inspection:** `GET /v2/workers` returns all registered workers (id, name, online/offline status, advertised `drivers`, protocol version, `lastHeartbeatAt`) alongside the central scheduler summary (`mode: "central"`, `scheduledJobs`, `activeJobs`, `deduplication: "idempotent-single-worker"`).
- **Worker transport:** workers connect outbound to `/v2/ws/worker` (RFC 6455 WebSocket), send `worker.hello` with their probed drivers (`container`, `microvm`), exchange heartbeats every 25 seconds (`WS_HEARTBEAT_INTERVAL_MS = 25_000`), and reconnect with jittered exponential backoff (1s to 30s). The Control Plane prunes workers silent past 3 heartbeat intervals (`WORKER_STALE_MULTIPLIER = 3`) and marks orphaned online rows offline on boot.

## Fail-Closed Model Routing and Live Model Discovery

Model resolution (`src/v2/control-plane/model-routing.ts`) never silently swaps a pinned vendor model to a different vendor.

- **Neutral tiers (`fast`, `balanced`, `deep`, `default`):** `default` aliases `balanced`. Neutral tiers auto-route across configured workspace or global provider keys in preference order (`anthropic`, `gemini`, `openai`, `openrouter`).
- **Concrete model pins (`sonnet`, `claude-sonnet-4-6`, `gemini-2.5-pro`, `gpt-4.1`, `o3`):** resolve strictly to their own provider. When `allowOpenRouterProxy` is true (the default) and an `openrouter` key is configured, the exact same upstream model can route via OpenRouter (for example `anthropic/claude-sonnet-4.6`). Cross-vendor failover happens only via an explicit opt-in fallback list, `allowProviderFallback: true`, or a human-approved trusted override.
- **Fail-closed `missing-key:<provider>` Candles:** if a requested model cannot resolve against configured keys, `POST /v2/workspaces/:ws/model-resolve` returns HTTP 422 and lights one deduplicated high-severity Candle (`missing-key:<provider>` or `missing-key:any`) listing concrete remap suggestions.
- **Trusted human overrides (`sql/v2/003_model_routing.sql`):** verified human operators can remap pins or tiers without editing `.darius.toml` files via `workspace_model_overrides`:
  - `GET /v2/workspaces/:ws/model-overrides` lists workspace and global overrides.
  - `POST /v2/workspaces/:ws/model-overrides` (`{ fromModel, toModel, scope? }`) stores a workspace or global (`_global` / `scope: "global"`) override, appends a `trusted` `operator.ruling` event, and marks any matching lit `missing-key:<provider>` Candle as `answered`.
  - `DELETE /v2/workspaces/:ws/model-overrides/:fromModel` (optional `?scope=global`) removes an override.
- **Live server-side model discovery (`src/v2/control-plane/model-catalog.ts`):**
  - `GET /v2/models` (optional `?workspace=<slug>&provider=<name>&refresh=1`) decrypts vaulted keys strictly inside the Control Plane, queries each upstream provider's `/models` endpoint (`generativelanguage.googleapis.com`, `api.anthropic.com`, `api.openai.com`, `openrouter.ai`), filters out non-chat models (embeddings, image, audio, TTS, moderation), infers tiers, and returns public metadata only.
  - Results use an in-memory 10-minute TTL cache with single-flight deduplication so concurrent requests share one upstream fetch.
  - Saving a key via `POST /v2/keys` automatically extinguishes matching `missing-key:<provider>` and `missing-key:any` Candles and triggers a background catalog prefetch (`enableModelPrefetch: true`).

## Interactive `darius console` and Agent `--exec` Mode

`darius console` (`src/cli/console.ts`, `src/v2/console/`) works in two modes:

- **Interactive TTY mode (`darius console`):** opens a status box card, tab-completed slash prompt, searchable arrow-key menus, masked TTY secret paste (stripping bracketed-paste ANSI escape sequences so pasted keys stay clean), and plain-text Master Djinn chat for the focused workspace.
- **Non-interactive agent mode (`darius console status` or `darius console --exec "<slash-command>"`):** prints clean, ANSI-free text with no interactive widgets. Secret prompts accept piped stdin when not on a TTY so raw keys never appear in argv.

Supported slash commands (`src/v2/contracts/console.ts`):

- `/` or `/menu`: open the interactive quick-action palette.
- `/status`: show Control Plane target, global state scope, central scheduler summary, online workers, fleet counts, vaulted keys, model overrides, chat focus, and backups.
- `/auth [status|keys|login <tailnet|token>|key [provider] [label] [--workspace <ws>|--global] [--budget <usd>] [--local-only]|logout]`: authenticate or store provider keys. In interactive TTY mode, storing a key on the Control Plane immediately launches the live post-key model picker to choose default (`balanced`), `fast`, `deep`, or pinned `sonnet` mappings.
- `/model [available [provider] [--refresh]|select [tier|pin]|list [ws]|resolve <model|tier|a,b> [ws] [--light-candle]|remap <from> <to> [--workspace <ws>|--global]|clear <from>]`: browse live provider models, test fail-closed resolution, and manage trusted overrides.
- `/db [status|local <dsn>|remote <url>]`: switch between local Postgres and a remote Control Plane.
- `/backup [status|set <bucket> [endpoint] [region]|prune <on|off>]`: configure S3 backup and Parquet event destinations.
- `/djinn [list|use <workspace>|steer <workspace-or-djinn> <text>]`: list Djinns, focus a workspace for chat, or steer a Djinn directly.
- `/candles [list|answer <ws> <key> <note>|accept <ws> <key>|out <ws> <key>]`: inspect and resolve lit Candles.
- `/memory [rulings|candles|findings|vigils|<SQL>]`: run workspace-scoped read-only DuckDB memory queries.
- `/workspaces` or `/ws [workspace]`: list synced workspaces or switch active chat focus.
- `/workers`: inspect connected Machine Workers, drivers, heartbeats, and central scheduler status.
- `/help` (or `/?`) and `/quit` (or `/exit`, `/q`).

## Current Worker Implementation Status

As of `v0.169.0`, the Control Plane, PostgreSQL 17 store, model routing, live `/v2/models` discovery, `darius console`, DuckDB memory, SEP-3415 MCP Events, Collie Wire v2 bridge, Lut Gholein Automation Dashboard, and tracker migration are implemented and verified by the `test/v2-*.test.ts` suites.

For Machine Workers:

- **Live today:** the standalone worker daemon (`bun src/v2/worker/main.ts`) probes host drivers (`podman`, `/dev/kvm`), authenticates and connects outbound to `/v2/ws/worker` with 25-second heartbeats and jittered reconnect backoff, and runs the `WorkerDaemon` worktree and sandbox lifecycle. Multi-provider HTTP adapters (`src/v2/worker/providers.ts`) and both OCI and microVM sandbox drivers are implemented and tested.
- **Next before full v1 cutover:** `src/v2/worker/main.ts` currently wires a deterministic-only noop provider (`createNoopProvider()`) and a single `DARIUS_WORKER_REPO_PATH` fallback. Wiring live vaulted Pi provider credentials into dispatched worker runs and adding per-worker repo-affinity routing are the remaining worker milestones before retiring legacy v1 scheduled timers.

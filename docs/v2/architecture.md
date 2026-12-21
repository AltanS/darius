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

One central PostgreSQL 17 database (`sql/v2/001_initial.sql` through `006_job_instructions.sql`) stores all operational state:

- Fleet and auth: `workspaces`, `workspace_repos`, `workers`, `workspace_keys`, `workspace_model_overrides`, `api_tokens`, `capability_policies`, `spend_ledger`, `mcp_event_edges`, `webauthn_credentials`.
- Execution and decisions: `djinns`, `djinn_messages`, `jobs`, `runs`, `run_steps`, `run_journal`, `run_blobs`, `candles`, `approvals`, `events`.
- Tracker: `milestones`, `specs`, `spec_deps`, `spec_checks`, `worklog_threads`, `worklog_entries`, `spec_claims`.

The append-only `events` table flushes losslessly (`src/v2/memory/event-sink.ts`) to Hive-partitioned object storage (`<prefix><workspaceId>/dt=<YYYY-MM-DD>/events-<firstSeq>-<lastSeq>.parquet` via DuckDB CLI with ZSTD compression, or `.ndjson` fallback).

Djinns and operators query workspace history via `POST /v2/memory/query` and the Pi `query_memory` tool (`src/v2/memory/pi-tool.ts`) over five canonical read-only views defined in `sql/v2/duckdb_views.sql`: `v_workspace_events`, `v_trusted_rulings`, `v_lit_candles`, `v_recent_findings`, and `v_vigil_latest`. Every event row carries a two-zone trust tag: `trusted` (verified human operator rulings only) or `untrusted` (Djinns, worker turns, and external data, always wrapped as quoted data for models).

### 5. MCP Server and MCP Events (SEP-3415)

darius v2 ships a zero-dependency JSON-RPC 2.0 MCP server (`src/v2/mcp/`) across two transports sharing one tool, prompt, and resource catalog:

- **Remote Control Plane Streamable HTTP (`POST /v2/mcp`):** runs alongside SEP-3415 event routes behind `ALLOWED_HOSTS`, `PROXY_IPS` / `X-Tailnet-Device`, scoped Bearer tokens, CSRF/Origin checks, NUL-byte rejection, and the 25 MiB body cap.
- **Local stdio CLI (`darius mcp [--project <name>] [--url <url>] [--cwd <dir>] [--remote-only]`):** serves local tracker tools (honoring `--project`, `cwd`, and umbrella discovery) and proxies v2 Control Plane tools to `POST <origin>/v2/mcp`. Passing `--remote-only` (or `DARIUS_MCP_REMOTE_ONLY=1`) makes the remote v2 Control Plane the sole active tracker writer, auto-infers `workspace` from `.darius.toml`, and refuses local tracker mode (`code: "remote_only_mode"`). The Control Plane origin is fixed at startup (`--url`, `DARIUS_V2_URL`, or `v2-console.json`) and cannot be redirected by model tool calls; stored console tokens are sent only to the exact stored console origin, and `DARIUS_V2_TOKEN` binds only to that startup origin. `darius mcp` refuses unattended ritual runs (`DARIUS_RUN`, `DARIUS_RUN_POLICY`, sandbox mask, and harness gate).

darius enforces its three-scope model strictly (`src/v2/contracts/api.ts`):

- `read`: fleet status, workspaces (including unregistered worker-discovered repos), workers, tracker reads, Milestone Finder, Djinn threads, read-only DuckDB memory queries (`trusted_only` vs `all_untrusted`), and SEP-3415 MCP event discovery/polling.
- `order`: tracker writes, claims, worklogs, local verification and work-loop verbs, lighting Candles, untrusted-zone MCP Djinn messages, Task Djinn branch handoffs, and lossless `darius_v2_push_tracker` pushes.
- `approve`: verified human operator only. MCP agents never hold `approve` scope and can never answer, accept, or extinguish Candles, resolve capability approvals, create workspaces, write vaulted keys, set model overrides, pin fast paths, or revoke passkeys. Calling a human-only action or missing workspace returns structured `human_approval_required`, `approver_device_required`, or `passkey_required` guidance with the exact `/v2/ui` link. Under device-split approvals (`REQUIRE_PASSKEY_APPROVE=0` with `APPROVER_DEVICES` set to a dedicated approver device such as a phone), workstations and workers stay capped at `order` scope while the approver device approves directly in `/v2/ui` without WebAuthn ceremony.

Canonical Darius skills (`skills/*.md` plus the generated `darius` skill) are exposed with zero duplication as read-only MCP tools (`darius_skills_list` and `darius_skill_get`), MCP Resources (`darius://skills/<slug>`), and MCP Prompts (`darius-<slug>` plus parameterized workflows `migrate-v1-to-v2`, `work-loop`, `triage-candles`, `umbrella-discovery`, and `crystal-compile`). This allows Claude Code, `agy`, Codex, and other MCP hosts to read Darius procedures on demand without installing global static skill files.

Outbound SEP-3415 MCP Events (`candle.lit`, `candle.updated`, `vigil.flagged`, `djinn.completed`, `approval.requested`, `workspace.contract_event`) support discovery (`GET /v2/mcp/events/list`), cursor polling (`POST /v2/mcp/events/poll`), subscriptions (`POST /v2/mcp/events/subscribe`), and SSE streaming (`GET /v2/mcp/events/stream`). Cross-workspace event routing (`POST /v2/mcp/events/route`) requires an enabled, human-approved row in `mcp_event_edges`.

#### MCP Client Setup

Connect local agent sessions over stdio so they can use both local tracker commands and the configured v2 Control Plane:

```bash
# Claude Code (local stdio server)
claude mcp add darius -- darius mcp

# Claude Code (explicit Control Plane URL and default project)
claude mcp add darius -- darius mcp --project acme-web --url https://darius.example.internal
```

JSON client configuration (`.mcp.json`, `agy`, or any stdio MCP host):

```json
{
  "mcpServers": {
    "darius": {
      "command": "darius",
      "args": ["mcp"]
    }
  }
}
```

Remote Streamable HTTP MCP clients can also connect directly to `https://darius.example.internal/v2/mcp` using a scoped `read` or `order` Bearer token in the `Authorization` header (never embed tokens in URLs or committed files).

### 6. Automation Dashboard, Collie v2, and `darius console`

- **Lut Gholein Automation Dashboard (`/v2/ui`, `src/v2/web/`):** self-hosted, zero-CDN HTML/CSS/JS UI using Darius's Lut Gholein design language (dark sandstone + Papyrus light themes, self-hosted Cinzel `.woff2` fonts, square corners, 16x16 glyphs, distinct-shape `StateMark`s, strict zero-inline CSP, and live SSE refresh notices). Serves Fleet Overview (`GET /v2/ui`), phone-first Approvals (`GET /v2/ui/approve` with GET-only URL param pre-fill for model overrides, workspace adoption, Candles, and pending capability writes; `/v2/ui/approvals` redirects), Djinns Desk (`GET /v2/ui/djinns`), Workers & Jobs (`GET /v2/ui/workers`), Models & Keys (`GET /v2/ui/settings/models`), DuckDB Memory Explorer (`GET /v2/ui/memory`), Workspace Desk (`GET /v2/ui/w/:ws` with horizontal tabs), Milestone Detail (`GET /v2/ui/w/:ws/milestones/:slug` with top summary and safe AST Markdown), and global `/` and `Cmd+K` Milestone Finder. Authenticated `GET /` redirects to `/v2/ui`. Human operators can also resolve pending capability approvals via `POST /v2/approvals/:id/resolve`.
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

## M4 Autonomous Membrane Primitives

Migration `sql/v2/005_m4_autonomous_membrane.sql` adds the M4 autonomous membrane layer on top of the six core primitives. It hardens operator approvals, isolates untrusted external data, journals every worker turn encrypted at rest, enables cross-host resume and speculative forks, and supports human-pinned fast paths.

### 1. Browser CSRF Guard and WebAuthn Passkey Step-Up

- **Fail-closed CSRF guard (`src/v2/control-plane/csrf.ts`):** Every mutating request checks `Sec-Fetch-Site`, `Origin`, and `Referer`. Ambient tailnet and cookie mutations require `application/json` or `application/octet-stream` and reject browser-simple media types such as `text/plain` or form encodings.
- **Approver devices and passkey step-up (`src/v2/control-plane/auth.ts`, `src/v2/control-plane/webauthn.ts`):** Operators can split day-to-day workstations (`workstation-1`, `laptop-1`) from approver devices (`phone-1`) and require single-use FIDO2/WebAuthn assertions (`ES256` P-256 or `EdDSA` Ed25519) bound to the canonical SHA-256 hash of each approval payload. Passkey step-up protects all human policy and approval routes: `POST /v2/workspaces` (create-only workspace registration, with Adopt/Create UI in `/v2/ui`), `POST /v2/keys`, `POST /v2/candles/action`, `POST /v2/approvals/:id/resolve`, `POST /v2/workspaces/:ws/model-overrides`, `DELETE /v2/workspaces/:ws/model-overrides/:from`, `POST /v2/workspaces/:ws/jobs/:slug/fast-path`, `POST /v2/mcp/events/edges`, and `DELETE /v2/auth/passkeys/:id`.
- **Bootstrap and subsequent enrollment:** Enrolling the first passkey requires a server-side bootstrap secret. Enrolling every additional passkey requires a fresh WebAuthn assertion signed by an already enrolled passkey.

### 2. Causal Capability Kernel and Bay Declassification Executor

- **Monotonic trust lattice (`src/v2/control-plane/causal-kernel.ts`):** Data carries a three-level causal trust label: `trusted < untrusted_internal < untrusted_external`. Memory queries (`POST /v2/memory/query`) support an explicit `dataset` selector (`trusted_only` or `all_untrusted`).
- **Opaque handles and quarantine extractor:** Untrusted external payloads live behind content-addressed opaque handles (`$h:<id>`) in `OpaqueHandleStore`. Models see only structural metadata (`contentType`, `byteLength`, `trustLabel`, `allowedSinks`). A disposable zero-tool Quarantine Extractor (`runQuarantineExtractor`) extracts strictly bounded schemas (`enum`, `boolean`, `integer`, `repo_verified_ref`) while rejecting unbounded `string` fields and enforcing call caps.
- **Live `taint.sealed` containment:** Once a run dereferences `untrusted_external` content, Bay seals the run and sends a `taint.sealed` frame to the active worker. The worker locks its `http_fetch` executor to exact `fixedAllowedUrls` (blocking all mutating HTTP methods and arbitrary query strings) and forces git commits onto `darius/tainted/...` branches with `Darius-Trust-Label` and `Darius-Source-Events` trailers.
- **Bay-side single-use declassification (`src/v2/control-plane/bay-executor.ts`):** Approval-gated external writes execute directly from Control Plane RAM via `POST /v2/approvals/:id/execute`. Raw write credentials never leave Bay. Bay verifies human approval status, current run `attempt`, expiry, exact canonical `payloadSha256`, domain allowlists, SSRF protections, and manual redirect hops, consumes the approval atomically once, and logs a causal audit event.

### 3. Encrypted Run Journal, World Bundles, HTTP Cassettes, and Cross-Host Teleport

- **Attempt-fenced LLM proxy and encrypted journal (`src/v2/control-plane/run-journal.ts`):** Every `POST /v2/worker/llm-step` call checks `run.attempt` (returning HTTP 409 on stale attempts), adds authoritative spend to `runs.cost_usd` atomically on Bay, and writes an AES-256-GCM context-bound turn entry to `run_journal` (AAD bound to workspace, run, attempt, turn, and kind).
- **World bundles and HTTP cassettes (`src/v2/worker/git-bundle.ts`, `src/v2/worker/http-fetch.ts`):** After each turn, the worker commits WIP state on the run branch, creates a git bundle that includes unpushed local commits, serializes recorded `http_fetch` responses into a cassette, uploads both encrypted to `/v2/runs/:runId/blobs`, and emits `run.checkpointed`.
- **Cross-host resume and offline thaw (`src/v2/worker/thaw.ts`):** Calling `POST /v2/runs/:runId/resume` increments `attempt`, fences out stale workers on both HTTP and WebSocket frames, and dispatches `job.thaw` to an online worker. The new worker hydrates the git bundle and cassette from Bay, replays recorded HTTP calls offline in `strict_replay` mode, and finishes the run without any remote git push. Operators can also inspect a checkpoint locally inside a sealed `--network=none` container via `prepareOfflineThawSession`.

### 4. Speculative N-Way Forks and Base-Commit Oracles

- **Speculative forks (`POST /v2/runs/:runId/fork`):** Bay prepares 1 to 8 isolated child runs from `forkFromTurn` on unique `darius/fork-<parentRunId>-<n>` branches. Mid-run forks (`forkFromTurn > 0`) fail closed on cross-vendor model switches. Forked runs use `fork_shared` HTTP caching that shares read responses and blocks mutating HTTP writes.
- **Base-commit check oracle:** Candidate forks are judged strictly against the check script extracted from `run_start_sha`. A fork that deletes or edits test files to fake a pass fails the base-commit check and is rejected.

### 5. Membrane Hardening, Pinned Fast Paths, and External Crystal Compiler

- **Worktree and sandbox hardening (`src/v2/worker/worktree.ts`, `src/v2/worker/dep-cache.ts`):** Sandbox file operations reject symlinks and path traversals (`assertNoSymlinkEscape`). Commits fail closed on forbidden control segments (`.git`, `.claude`, `.darius.toml`, `.mcp.json`, `.envrc`). Workers enforce exact driver matching with zero silent fallback and mount dependency caches read-only.
- **Pinned fast paths (`exit 0` and `exit 75` deopt):** Humans can pin a read-only fast-path artifact to a job via `POST /v2/workspaces/:ws/jobs/:slug/fast-path`. The worker runs the pinned command outside `/workspace`. Exit `0` applies validated structured writes at zero LLM cost. Exit `75` emits `jit.deopt`, recreates a clean worktree from `runStartSha` (preserving earlier branch commits while wiping dirty files), and wakes the LLM Djinn with the deopt frame.
- **External Git-pinned Crystal Compiler skill (`skills/darius-crystal-compiler/`):** The compiler lives strictly outside `src/v2/` with zero runtime dependencies (`SKILL.md` and `compile.ts`). A Task Djinn exports historical `run_journal` traces, calls `splitTrainAndHeldOut` (requiring at least 2 held-out traces and 1 training trace), synthesizes a read-only candidate script from training traces only, runs `evaluateCandidateFastPath` against every held-out trace and the base-commit check oracle, and creates a human-reviewable promotion Candle via `buildPromotionCandleProposal`. Replay verifies observed held-out cases only and never auto-promotes without human approval.

### M4 Schema Tables, Environment Variables, and HTTP Routes

New tables in `sql/v2/005_m4_autonomous_membrane.sql`:

- `run_journal`: encrypted per-turn model exchanges, causal `source_event_ids`, trust labels, WIP commit SHAs, blob pointers, and per-turn spend, uniquely indexed by `(run_id, attempt, turn_index)`.
- `run_blobs`: context-bound AES-256-GCM encrypted `git_bundle`, `http_cassette`, `fast_path_script`, and `opaque_handle` artifacts with SHA-256 digests and byte lengths.
- `webauthn_credentials`: enrolled `ES256` and `EdDSA` passkey public keys, Relying Party IDs, monotonic `sign_count`, and usage timestamps.

The migration also extends `events` and `djinn_messages` with `trust_label`, `runs` with `attempt`, `run_start_sha`, `pinned_image_digest`, `parent_run_id`, `fork_from_turn`, `worker_reported_cost_usd`, `trust_label`, and `taint_source_event_ids`, `jobs` with `fast_path_pin_json`, and `approvals` with `attempt`, `payload_sha256`, `method`, `target_url`, `credential_label`, `source_event_ids`, `expires_at`, and `consumed_at`.

New Control Plane environment variables (`src/v2/main.ts`):

- `APPROVER_DEVICES`: optional comma-separated subset of `ALLOWED_DEVICES` allowed to approve or step up with a passkey (for example `phone-1`). Other allowed devices (for example `workstation-1`) stay capped at `order` scope.
- `REQUIRE_PASSKEY_APPROVE`: set to `1` to require single-use WebAuthn passkey step-up on human approval routes instead of accepting ambient tailnet headers.
- `WEBAUTHN_RP_ID`: Relying Party ID for WebAuthn challenges and assertions (for example `darius.example.internal`).
- `PASSKEY_BOOTSTRAP_SECRET`: one-time bootstrap secret required to enroll the first passkey when zero credentials exist. Subsequent enrollments require an assertion from an existing passkey.
- `BAY_WRITE_ALLOWED_DOMAINS`: comma-separated domain allowlist for Bay-side `POST /v2/approvals/:id/execute` external writes (fails closed when empty).

New Control Plane HTTP routes (`src/v2/control-plane/http.ts`):

- `GET /v2/auth/passkeys`, `POST /v2/auth/passkeys/challenge`, `POST /v2/auth/passkeys/register/verify`: passkey inventory (without exposing public key PEMs), single-use challenge issuance, and enrollment verification.
- `GET /v2/tokens`, `DELETE /v2/tokens/:id`: metadata-only inventory and immediate human-only revocation of paired `api_tokens` (enforcing `expires_at` in `authenticateRequest` and recording durable rulings in `operator_audit_log` via `sql/v2/008_handoff_hardening.sql`).
- `POST /v2/handoffs`, `POST /v2/handoffs/:id/confirm`, `POST /v2/handoffs/:id/claim`, `POST /v2/handoffs/:id/cancel`: short-lived (5-minute) single-use QR approval handoffs (`sql/v2/007_handoffs.sql`) backing `darius pair` (workstation-generated `dar_...` tokens hashed before staging so raw tokens never cross the wire, strictly capped at `read` or `order` scope, never `approve`) and `darius vault push` / `darius console` `/auth key` (AES-256-GCM staged secrets with keyed HMAC fingerprints, inactive until approver-device confirmation on `/v2/ui/approve?handoff=<id>`). Generic Approvals Inbox cards require typing the 6-character terminal verify code, while scanned QR links hold to confirm directly.
- `GET /v2/workspaces/:ws/jobs`, `POST /v2/workspaces/:ws/jobs`: list or upsert workspace jobs with automatic `nextDueAt` cron calculation.
- `POST /v2/workspaces/:ws/jobs/:slug/fast-path`: human-approved pinning of a fast-path `blobSha`, `imageDigest`, command, and policy JSON (writes a `trusted` `operator.ruling` event).
- `POST /v2/runs/:runId/blobs`, `GET /v2/runs/:runId/blobs/:blobId`: attempt-fenced encrypted blob upload and run-scoped decrypted blob download.
- `GET /v2/runs/:runId/journal`: decrypt and read recorded `run_journal` turns (supports optional `?attempt=<n>`).
- `POST /v2/runs/:runId/resume`: increment `attempt`, fence stale workers, and dispatch `job.thaw` to an online worker.
- `POST /v2/runs/:runId/fork`: spawn 1 to 8 speculative child runs from `forkFromTurn` with same-vendor mid-run enforcement.
- `POST /v2/approvals/:id/execute`: single-use Bay-side execution of an exact-hash approved external write using vaulted credentials.

## Current Worker Implementation Status

As of `v0.169.0`, the Control Plane, PostgreSQL 17 store, model routing, live `/v2/models` discovery, `darius console`, DuckDB memory, SEP-3415 MCP Events, Collie Wire v2 bridge, Lut Gholein Automation Dashboard, and tracker migration are implemented and verified by the `test/v2-*.test.ts` suites.

For Machine Workers:

- **Live today:** the standalone worker daemon (`bun src/v2/worker/main.ts`) probes host drivers (`podman`, `/dev/kvm`), authenticates and connects outbound to `/v2/ws/worker` with 25-second heartbeats and jittered reconnect backoff, and runs the `WorkerDaemon` worktree and sandbox lifecycle. Multi-provider HTTP adapters (`src/v2/worker/providers.ts`) and both OCI and microVM sandbox drivers are implemented and tested.
- **Next before full v1 cutover:** `src/v2/worker/main.ts` currently wires a deterministic-only noop provider (`createNoopProvider()`) and a single `DARIUS_WORKER_REPO_PATH` fallback. Wiring live vaulted Pi provider credentials into dispatched worker runs and adding per-worker repo-affinity routing are the remaining worker milestones before retiring legacy v1 scheduled timers.

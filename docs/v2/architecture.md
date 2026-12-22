# darius v2 Architecture

darius v2 is a workflow scheduler and speakable durable Djinn platform. It runs beside manual engineering sessions, automates scheduled checks and work, and keeps the human operator in full control.

For exact routes, schemas, flags, and tool catalogs, read the canonical sources:

- Schema and views: `sql/v2/`
- HTTP routes and policy gates: `src/v2/control-plane/http.ts`
- MCP tools, resources, and prompts: `src/v2/mcp/catalog.ts`
- Console slash commands: `src/v2/contracts/console.ts` (or `/help` inside `darius console`)
- Deployment config: [`bay-deploy.md`](bay-deploy.md) and `deploy/bay.toml.example`

## Six Core Primitives

### 1. Speakable Durable Djinns

Each workspace has one durable **Workspace Master Djinn**. It sleeps at zero cost when idle and wakes on schedules, failed checks, inbound events, or operator messages. It stays responsive to the operator and spawns sandboxed **Task Djinns** on plain `darius/...` git branches for heavy work.

Task Djinns execute through the multi-provider Pi runtime (`src/v2/worker/pi-runtime.ts`, `src/v2/worker/providers.ts`). Provider API keys live AES-256-GCM encrypted in Postgres and stay inside the Control Plane. Workers never receive raw provider keys. They call the Control Plane LLM proxy (`POST /v2/worker/llm-step`), which enforces per-workspace daily spend caps (default `$10` when omitted; explicit `null` means unlimited), per-key monthly budgets, and per-run turn and USD limits.

### 2. Ephemeral Sandboxes and Capability Proxy

Deterministic checks run first at zero model cost. Passing checks record an event and close without calling a model.

Sandboxed execution uses a two-driver `SandboxDriver` seam with zero silent fallback:

- `container` (default): rootless OCI (`podman`) with no network, dropped capabilities, ephemeral tmpfs scratch paths, read-only `/nix/store`, and isolated git worktrees with `.git` mounted read-only.
- `microvm` (opt-in): NixOS `microvm.nix` over KVM with zero guest network interfaces, read-only `/nix/store` over `virtiofs`, and `vsock` proxy transport.

No sandbox sees host `$HOME`, host sockets, or raw API secrets. Outbound reads go through a host-side Capability Proxy (`src/v2/worker/capability-proxy.ts`) enforcing domain and method allowlists, SSRF and DNS-rebinding guards, and read-only `GET`/`HEAD` restrictions whenever a run reads untrusted external content.

Scheduled jobs can attach repo-relative `skillPath` files (including `.claude/skills/...`, while blocking `.git`, `.env*`, and symlink escapes), `instructions`, and `fixedAllowedUrls`. Workers expose sealed `http_fetch` (with optional HTML `extractText` and full-body `contains` checks), `light_candle`, and `propose_external_write` (which requests human approval for single-use execution on the Control Plane).

### 3. Candles (Keyed Decision Bridge)

A **Candle** is one deduplicated decision unit keyed by `(workspace_id, key)` with four states: `lit`, `answered`, `accepted`, and `out`.

Reversible work inside policy runs quietly. Human judgment, risk acceptance, missing keys, or policy overrides light a Candle across the web UI, Collie v2 Hill, `darius console`, and outbound MCP Events (`candle.lit`).

Only a verified human operator (`approve` scope) can `answer`, `accept`, or extinguish a Candle. Answering or accepting appends a `trusted` event and wakes the owning Djinn immediately.

### 4. Central Postgres, Immutable Event Log, and DuckDB

One central PostgreSQL 17 database stores all fleet, auth, execution, decision, and tracker state (`sql/v2/`). Migrations track SHA-256 digests and reject edits to historical files.

The append-only `events` table flushes losslessly (`src/v2/memory/event-sink.ts`) to Hive-partitioned S3 object storage as ZSTD Parquet (via the DuckDB CLI bundled in the image, with NDJSON fallback). Operators can inspect status and trigger flushes via `/v2/memory/sink-status`, `/v2/memory/flush`, MCP, or `/backup flush`.

Djinns and operators query history over five read-only DuckDB views defined in `sql/v2/duckdb_views.sql`: `v_workspace_events`, `v_trusted_rulings`, `v_lit_candles`, `v_recent_findings`, and `v_vigil_latest`. Every event carries a two-zone trust tag: `trusted` (verified human operator rulings only) or `untrusted` (Djinns, workers, and external data, always wrapped as quoted data for models).

### 5. MCP Server and MCP Events (SEP-3415)

A zero-dependency JSON-RPC 2.0 MCP server (`src/v2/mcp/`) shares one catalog across two transports:

- **Remote Streamable HTTP (`POST /v2/mcp`):** runs behind host, tailnet-proxy, Bearer-token, CSRF/Origin, NUL-byte, and payload-size guards.
- **Local stdio CLI (`darius mcp`):** serves local tracker tools and proxies v2 Control Plane tools. Passing `--remote-only` (or `DARIUS_MCP_REMOTE_ONLY=1`) makes the Control Plane the sole active tracker writer, infers `workspace` from `.darius.toml` or `DARIUS_PROJECT`, and refuses local tracker mode.

The Control Plane origin is fixed at startup (`--url`, `DARIUS_V2_URL`, or `v2-console.json`). Model tool calls cannot redirect it, and stored console tokens are sent only to their exact stored origin. Both transports refuse unattended ritual runs.

Three-scope authorization applies everywhere (`src/v2/contracts/api.ts`):

- `read`: fleet, workspace, worker, tracker, Djinn thread, memory, and event reads.
- `order`: tracker writes, claims, worklogs, job upserts, lighting Candles, untrusted-zone Djinn messages, branch handoffs, and tracker pushes.
- `approve`: verified human operator only. MCP agents never hold `approve` scope. Calling a human-only action returns structured `human_approval_required`, `approver_device_required`, or `passkey_required` guidance pointing to `/v2/ui/approve`.

Canonical Darius skills (`skills/*.md`) are served on demand via MCP tools, resources (`darius://skills/<slug>`), and prompts without installing static local skill files. Outbound SEP-3415 MCP Events support discovery, cursor polling, subscriptions, and workspace-scoped SSE streaming. Cross-workspace event routing requires a human-approved edge.

```bash
# Connect Claude Code over local stdio (sole-writer remote mode)
claude mcp add darius -- darius mcp --url https://darius.example.internal --remote-only
```

Remote Streamable HTTP clients connect directly to `https://darius.example.internal/v2/mcp` with a scoped `read` or `order` Bearer token in the `Authorization` header.

### 6. Lut Gholein Web UI, Collie v2, and `darius console`

- **Web UI (`/v2/ui`, `src/v2/web/`):** self-hosted, zero-CDN Lut Gholein interface (24x24 carved icons, dark sandstone and Papyrus light themes, strict zero-inline CSP, live SSE updates; run `node scripts/v2-ui-preview.ts --host 127.0.0.1` for a seeded local preview). It covers fleet overview, Djinns, workers and jobs, models and keys, DuckDB memory, workspace tracker desks, and a phone-first **Approvals** flow (`/v2/ui/approve`, `/v2/ui/approvals` redirect).
- **Phone-first Approvals and QR handoffs:** `/v2/ui/approve` supports GET-only query pre-fill (including `action=store-key` with `external-http` vault credentials and `handoff=<id>`), 1-second hold-to-confirm buttons, persistent post-confirm completion cards, and a header bar Approvals indicator. Terminal flows (`darius pair`, `darius vault push`, `darius console`, and `darius v2 push-tracker`) issue short-lived, single-use QR handoffs. `darius pair` hashes workstation-generated tokens locally so raw tokens never cross the wire, caps paired tokens at `read`/`order` with expiry and immediate revocation in `/v2/ui/settings/models`, and records global rulings in `operator_audit_log`. Generic Approvals Inbox cards enforce typing the terminal verify code, while scanned QR links hold to confirm directly.
- **Collie v2 Bridge (`src/v2/collie/`):** Wire v2 client syncing Djinns, Candle/approval cards with first-answer-wins parity, and live steering.
- **`darius console` (`src/cli/console.ts`):** interactive TTY slash-command TUI with masked secret paste and QR handoff fallbacks, plus ANSI-free `--exec` mode for scripts.

## Global State vs Local Console Pointer

All durable state lives once in the central Control Plane Postgres database. Every machine keeps only a non-secret pointer at `~/.config/darius/v2-console.json` (mode, remote URL, backup metadata, auth mode, active workspace focus). Local bearer tokens stay in a separate `0600` `v2-secrets.json` file.

## Central Single-Dispatch Scheduler and Machine Workers

Scheduling runs exclusively in the Control Plane (`src/v2/control-plane/scheduler.ts`). Machine Workers never self-schedule.

- **Idempotent dispatch:** every due job slot creates at most one run (`job:<id>:<nextDueAt>`), preventing double-runs across multiple workers.
- **Three-strike auto-blocking:** three consecutive identical failures (`FAILURE_BLOCK_THRESHOLD = 3`) block the job and light `job-blocked:<slug>`.
- **Device-bound WebSockets and repo affinity:** workers connect outbound to `/v2/ws/worker` with 25-second heartbeats and jittered exponential backoff. Tailnet-authenticated worker sockets bind to their device name. Workers advertise discovered local repos so jobs route only to hosts holding the repo.

## Trust Model and Approval Architectures

darius supports two human approval modes configured on the Control Plane:

- **Device-split approvals (Architecture 2, `REQUIRE_PASSKEY_APPROVE=0`):** requires non-empty `APPROVER_DEVICES` (for example a phone). Workstations and workers stay capped at `order` scope and receive fail-closed `approver_device_required` responses on human-only approvals. Pending capability approvals default to a 12-hour TTL, auto-expire on both worker and Control Plane without wedging the Djinn, and permit fail-safe `denied` resolution from `order` scope (recorded as an untrusted `approval.resolved` event, never a trusted ruling). The approver device confirms approvals directly in `/v2/ui/approve` without WebAuthn ceremony.
- **Passkey step-up (`REQUIRE_PASSKEY_APPROVE=1`):** requires single-use FIDO2/WebAuthn assertions (`ES256`/`EdDSA`) bound to the canonical SHA-256 hash of each approval payload. Enrolling the first passkey uses a server-side bootstrap secret; every additional passkey requires an assertion from an enrolled passkey. Revoking the last passkey is blocked while passkey mode is active.

All mutating HTTP routes enforce a fail-closed CSRF guard (`Sec-Fetch-Site`, `Origin`, `Referer`, and strict JSON/octet-stream content types for ambient auth).

## Fail-Closed Model Routing

Model resolution (`src/v2/control-plane/model-routing.ts`) never silently swaps a pinned vendor model to a different vendor.

- Neutral tiers (`fast`, `balanced`, `deep`, `default`) auto-route across configured keys in preference order (`anthropic`, `gemini`, `openai`, `openrouter`).
- Concrete pins resolve strictly to their own provider (or the exact same upstream model via OpenRouter when allowed). Cross-vendor failover requires an explicit fallback list or a human-approved override.
- Unresolvable models fail closed with HTTP 422 and light one deduplicated `missing-key:<provider>` Candle. Saving a matching key extinguishes it automatically and prefetches the provider catalog.
- Live discovery (`src/v2/control-plane/model-catalog.ts`) decrypts vaulted keys only inside the Control Plane, filters out non-chat models, and caches results in memory with single-flight deduplication.

## M4 Autonomous Membrane

The M4 membrane hardens autonomous execution without adding worker-side secrets:

- **Causal capability kernel and Bay declassification:** data follows `trusted < untrusted_internal < untrusted_external`. Untrusted external payloads sit behind opaque handles (`$h:<id>`); models see metadata only, and a zero-tool Quarantine Extractor outputs strictly bounded schemas. Once a run touches external content, `taint.sealed` locks `http_fetch` to exact `fixedAllowedUrls` and commits onto `darius/tainted/...` branches. Approval-gated external writes execute once directly from Control Plane RAM (`src/v2/control-plane/bay-executor.ts`) against `BAY_WRITE_ALLOWED_DOMAINS`, preserving `Basic`/`Bearer` vault credentials and verifying exact payload hashes, run attempts, expiry, and SSRF guards.
- **Attempt-fenced Run Journal and cross-host thaw:** every LLM proxy turn fences `run.attempt` (stale attempts get HTTP 409), records authoritative spend on the Control Plane, and writes an AAD-bound AES-256-GCM journal entry. Workers checkpoint WIP git bundles and HTTP cassettes after each turn so `resume` can increment `attempt`, fence stale workers, and thaw the run on another host with `strict_replay` HTTP caching.
- **Speculative forks and base-commit oracles:** mid-run forks spawn isolated child runs without allowing cross-vendor model switches. Candidate forks are judged against the check script from `run_start_sha`, preventing fake passes from deleting tests.
- **Membrane hardening and pinned fast paths:** file operations block symlink escapes and forbidden control paths (`.git`, `.claude`, `.darius.toml`, `.mcp.json`, `.envrc`). Human-pinned fast-path artifacts run outside `/workspace`: exit `0` applies validated writes at zero LLM cost, while exit `75` emits `jit.deopt`, resets to a clean worktree, and wakes the LLM Djinn.
- **External Crystal Compiler:** `skills/darius-crystal-compiler/` lives outside `src/v2/` with zero runtime dependencies. It trains only on training traces, verifies candidates against held-out traces and the base-commit oracle, and proposes promotion via Candle. Nothing auto-promotes without human approval.

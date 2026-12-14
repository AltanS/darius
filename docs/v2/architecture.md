# darius v2 Architecture

darius v2 is a small, unopinionated workflow scheduler and Djinn platform. It runs beside manual engineering sessions, automates scheduled work and checks, and keeps the human operator in full control.

## Six Core Primitives

### 1. Speakable Durable Djinns

Each workspace has one durable **Workspace Master Djinn**. The Master Djinn sleeps at zero cost when idle and wakes on schedules, failed checks, inbound events, or operator messages. It stays responsive to the operator at all times and spawns sandboxed **Task Djinns** for heavy work.

Task Djinns work on plain `darius/...` git branches. You can hand a manual branch to a Djinn, or check out a Djinn branch, commit a fix, and steer the Djinn via its durable mailbox.

Djinns execute through the multi-provider Pi runtime with deliberate per-workspace API keys stored encrypted in Postgres and hard spend caps.

### 2. Ephemeral Sandboxes and Capability Proxy

Deterministic checks run first at zero model cost. Passing checks log an event and close without invoking a model.

Sandboxed execution uses a two-driver `SandboxDriver` seam:

- `container` (default): rootless OCI (`podman`) with `--network=none`, `--cap-drop=ALL`, read-only `/nix/store`, and isolated git worktrees.
- `microvm` (opt-in): NixOS `microvm.nix` over KVM (Firecracker or Cloud Hypervisor) with zero guest network interfaces, read-only `/nix/store` over `virtiofs`, and `vsock` proxy transport.

No sandbox receives host `$HOME`, host sockets, or raw API secrets. Outbound HTTP passes through a host-side Capability Proxy. Any job reading untrusted external input runs with outbound writes and mutating capabilities blocked.

### 3. Candles (Keyed Decision Bridge)

A **Candle** is one deduplicated decision unit keyed by `(workspace, key)` with four states: `lit`, `answered`, `accepted`, and `out`.

The Master Djinn triages issues first. Reversible work inside policy runs silently. Human judgment, risk acceptance, or policy overrides light a Candle across the Automation Dashboard, Collie v2 Hill, CLI, and outbound MCP Events (`candle.lit`).

Only a verified human operator can `answer` or `accept` a Candle. That ruling appends a `trusted` event and wakes the owning Djinn immediately.

### 4. Central Postgres and Immutable Event Log with DuckDB

One central PostgreSQL 17 database stores operational state: workspaces, workspace icons, workers, Djinns, mailboxes, jobs, runs, Candles, approvals, vaulted keys, spend, and the full tracker (milestones, specs, checks, worklogs, and TTL spec claims).

An append-only event log flushes losslessly to partitioned object storage (Parquet or NDJSON by workspace and UTC date). Djinns query history via a read-only, workspace-scoped DuckDB SQL tool (`query_memory`) and derived views (`latest_vigils`, `lit_candles`, `open_findings`, `trusted_rulings`, `recent_runs`). Every row carries a two-zone trust tag: `trusted` (human operator only) or `untrusted` (Djinns and external data).

### 5. MCP Server and MCP Events (SEP-3415)

darius v2 exposes scoped HTTP and MCP endpoints with three token scopes:

- `read`: fleet status, dashboard, tracker reads, and read-only DuckDB memory queries.
- `order`: Djinn steering, branch handoffs, tracker writes, and lighting Candles.
- `approve`: human operator only (answering or accepting Candles, resolving approvals, managing keys and cross-workspace edges).

Outbound SEP-3415 MCP Events (`candle.lit`, `candle.updated`, `vigil.flagged`, `djinn.completed`, `approval.requested`) support cursor polling and SSE streaming. Cross-workspace event routing requires an explicit human-approved edge.

### 6. Automation Dashboard, Collie v2, and `darius console`

- **Automation Dashboard (`/v2/ui`):** server-rendered HTML views served from the Control Plane with Djinns, durables, workers, Candles, approvals, DuckDB memory explorer, workspace icon badges, `/` and `Cmd+K` Milestone Finder, and simple top milestone summaries.
- **Collie v2 Bridge (`src/v2/collie/`):** Wire v2 binary-framed client syncing Djinns, workspace avatars, Hill Candle/approval cards with first-answer-wins parity, and live operator steering.
- **`darius console`:** interactive terminal console with slash commands (`/status`, `/auth`, `/db`, `/backup`, `/djinn`, `/candles`, `/memory`, `/workspaces`, `/workers`), masked secret prompts, and separate `0o600` local secret storage.

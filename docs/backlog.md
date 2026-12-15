# Backlog: shipped v2 milestones and open items

This file tracks ideas originally deferred during the v1 migration (`docs/concept.md`), marks what
has now shipped in the **darius v2** Control Plane (`v0.156.0` through `v0.168.0`), and lists what
remains open. See [`docs/v2/architecture.md`](v2/architecture.md) and
[`docs/v2/cutover.md`](v2/cutover.md) for current v2 design and cutover gates.

## Shipped in v2

The major architectural items formerly deferred here now live in `src/v2/` and `sql/v2/`:

- **Central server and single-dispatch scheduler:** PostgreSQL 17 Control Plane (`src/v2/main.ts`,
  `src/v2/server.ts`, `sql/v2/001_initial.sql`..`003_model_routing.sql`) with one central
  idempotent scheduler (`job:<id>:<nextDueAt>`), outbound Machine Workers (`/v2/ws/worker`,
  `GET /v2/workers`), and the zero-CDN Automation Dashboard (`/v2/ui`).
- **Spend caps and three-strike backoff:** per-workspace daily spend caps (`workspaces.daily_spend_cap`),
  per-key monthly budgets (`workspace_keys.monthly_budget_usd`), `spend_ledger`, per-run turn and
  USD caps (`PiRunConfig.maxTurns`, `maxSpendUsd`), and three-strike job auto-blocking lighting
  `job-blocked:<slug>` (`src/v2/control-plane/scheduler.ts`).
- **Multi-provider adapters and deterministic-first checks:** Pi multi-provider runtime
  (`src/v2/worker/pi-runtime.ts`, `src/v2/worker/providers.ts`) for Anthropic, Gemini, OpenAI, and
  OpenRouter, plus zero-model `checkCommand` execution, fail-closed model routing, trusted human
  overrides (`workspace_model_overrides`), and live `/v2/models` provider discovery.
- **Interactive `darius console`:** slash-command TUI (`src/cli/console.ts`, `src/v2/console/`) with
  `/`, `/status`, `/auth`, `/model`, `/ws`, `/candles`, `/workers`, `/memory`, `/djinn`, masked
  TTY secret paste, live model pickers, and ANSI-free `--exec` mode.
- **Sandbox isolation and capability approvals:** rootless OCI (`container`) and opt-in NixOS
  `microvm.nix` (`microvm`) `SandboxDriver` implementations, host-side Capability Proxy
  (`src/v2/worker/capability-proxy.ts`), outside-sandbox worktree commits, and mid-run human
  capability approvals (`approval.requested` / `approval.resolved`).
- **DuckDB memory and SEP-3415 MCP Events:** lossless Hive-partitioned Parquet/NDJSON event sink,
  workspace-scoped read-only SQL (`POST /v2/memory/query`, `query_memory` tool) with two-zone
  (`trusted` / `untrusted`) provenance, outbound MCP Events (`list`, `poll`, `subscribe`, SSE
  `stream`), human-approved cross-workspace routing (`mcp_event_edges`), and Collie Wire v2 bridge.

## Next for v2 (pre-cutover)

Items still needed before retiring legacy v1 scheduled timers per [`docs/v2/cutover.md`](v2/cutover.md):

- **Live vaulted Pi provider credential wiring in `src/v2/worker/main.ts`:** replace the
  deterministic-only noop provider in the standalone worker entrypoint with decrypted per-run
  provider adapters outside the sandbox.
- **Per-worker repo-affinity routing:** advertise available local repositories from each worker so
  the central scheduler dispatches workspace jobs only to workers that hold that repo.

## Remaining v1 and deferred items

Legacy v1 features that remain unbuilt (mostly superseded by v2 once cutover completes):

### Spend caps (v1)

Partly built in 0.146.0 (see "Keys and cost" in `docs/concept.md` and `docs/keys.md`): v1 writes a
`run.cost` line per harness exit, enforces monthly budgets per key, caps single runs with
`max_usd`, and blocks rituals after three equal failures (0.150.0). Still unbuilt in v1:

- **Per-project daily cap for v1 plan runs:** `daily_usd` in `.darius.toml` (v2 covers daily
  workspace spend caps in `workspaces.daily_spend_cap`).
- **Notional spend cap on v1 plan logins:** limiting how much of a shared subscription usage window
  unattended v1 runs may take.

### Harnesses and surfaces (v1)

- Codex and opencode v1 harness adapters (v2 ships the multi-provider Pi runtime instead).
- v1 TUI profile screen and herdr plugin actions ("run this ritual now in a pane", "due list").
- v1 plain-command rituals without a model (shipped in v2 as deterministic-first `checkCommand`).
- v1 one-shot approval of a held shell command inside the regex gate (superseded in v2 by typed
  `approval.requested` / `approval.resolved` capability gates).
- v1 full `policy_sha` verification for runs started before 0.47.1.

### Candles: cut from the first v1 version

The v1 candle design note (2026-11-01) left these out on purpose (Candles shipped in 0.106.0 to
0.113.0):

- Reminders: nothing alerts again for a candle that stays open.
- Delivery by severity: choosing channels per severity rather than per ritual, vigil, or call.
- SMTP: the v1 email channel is HTTP JSON only.
- Tokens for v1 callers outside the tailnet (`POST /api/candle/light` takes tailnet identity only;
  v2 supports scoped Bearer tokens in `api_tokens`).
- v1 Due-screen TUI rows with answer/accept keys (v2 `darius console` ships `/candles` triage).
- v1 web address filters (status, ritual, severity) and open-candle lists on the ritual page.
- v1 web test button for email (`POST /api/email/test`; CLI `darius email test` exists).
- v1 HTTP relight API (`candle relight` and `candle blow-out` are CLI only).
- Follow-up for a candle from outside a run (no parent run exists).

### Run isolation (v1 box)

What the v1 bubblewrap box does not cover (v2 addresses sandbox isolation via rootless OCI
containers, NixOS microVMs, and the outside-sandbox Capability Proxy):

- Separate Unix user for v1 runs.
- Running v1 vigil sweep Commands inside the box.
- Git commits from a boxed v1 run (v2 commits outside the sandbox on `darius/...` branches).
- S3 bucket versioning for v1 sync buckets.
- Cross-host Tailscale ACL hardening for v1 web APIs.

### Marker v3 follow-ups

Left out of the v1 marker v3 design on purpose:

- `dir` on a ritual (working directory inside the checkout).
- Weekday lists (`days = [...]`).
- More than one `at` per ritual.
- Due-window expiration for missed occurrences.
- Shared store policies and a cross-repo policy library.
- `.mcp.json` forwarding and phase 3 vigils.
- Showing the source policy name on the v1 web ritual page.

# Architecture & Core Concepts

Darius v2 separates orchestration and secrets (the **Control Plane**) from untrusted code execution (stateless **Machine Workers**).

## The six primitives

1. **Speakable Durable Djinns.** Each workspace has one persistent **Master Djinn** on the Control Plane that holds conversation history, receives scheduled job triggers, lights Candles, and spawns ephemeral **Task Djinns**. Task Djinns execute inside isolated worker sandboxes on `darius/<slug>` git branches so operators can review and merge normal commits.
2. **Ephemeral Sandboxes & Capability Proxy.** Workers run Task Djinns inside rootless OCI containers (`container` driver, `podman` with `--network=none`). Zero LLM keys or external credentials ever enter the container. Workers proxy model turns through `POST /v2/worker/llm-step`, expose sealed read-only `http_fetch` (SSRF-protected and cassette-recorded), and emit declarative `propose_external_write` intents for Control Plane execution after human approval.
3. **Candles & Approvals.** A **Candle** is a keyed problem requiring human judgment (`lit`, `answered`, `accepted`, `out`). Repeated alerts for the same key update one Candle instead of spamming duplicates. **Approvals** pause risky capabilities (`propose_external_write`, workspace adoption) until a human approves them via `/v2/ui/approve` (or any `order`-scope caller denies them, or the TTL expires).
4. **Central PostgreSQL 17 & Immutable Event Log.** Workspaces, Djinns, jobs, runs, approvals, Candles, encrypted provider keys, and tracker records live in PostgreSQL 17 (`sql/v2/`). Every turn, tool call, ruling, and Candle transition appends an immutable event tagged `trusted` (human operator) or `untrusted` (agent/worker). Live `/v2/memory/query` runs a read-only SQL reader over those events (`v_workspace_events`, `v_trusted_rulings`, `v_lit_candles`, `v_recent_findings`, `v_vigil_latest`). When `DARIUS_S3_BUCKET` is configured, events also flush periodically to S3 as Hive-partitioned ZSTD Parquet for offline DuckDB analytics (`sql/v2/duckdb_views.sql`).
5. **MCP Server & Events (SEP-3415).** Both local stdio (`darius mcp --remote-only`) and remote Streamable HTTP (`POST /v2/mcp`) expose the same tool catalog (`read` and `order` scopes only), on-demand skills (`darius://skills/<slug>`), and outbound workspace events (`poll`, `stream`, or `webhook`).
6. **Central Tracker.** Milestones, specs, verification checklists, exclusive spec claims, and worklog threads live in Postgres rather than local `.tracker/` folders.

## Spend controls & model routing

- **Workspace daily spend cap:** `POST /v2/worker/llm-step` enforces each workspace's `dailySpendCap` (default `$10/day`, explicit `null` for unlimited) and returns HTTP `402` when exceeded.
- **Per-run guardrails:** Workers enforce per-run turn and USD caps inside the Pi runtime (`10` turns / `$2` default for Task Djinns; `8` turns / `$0.50` default for Master Djinns).
- **Provider keys:** Keys live encrypted in Postgres `workspace_keys` (AES-256-GCM with `VAULT_MASTER_KEY_HEX`). Optional `monthlyBudgetUsd` is currently stored as metadata for display and is not hard-enforced by `llm-step`. Note that v2 normalizes the Google provider ID to `gemini` (accepting `google` as an alias).
- **Model routing:** Workspaces route requests through logical tiers (`fast`, `balanced`, `deep`, `default`), pinned model IDs, or trusted operator overrides, and fail closed with a deduplicated `missing-key:<provider>` Candle if no key exists.

## Scheduling & execution lifecycle

- **Central scheduler:** Evaluates 5-field UTC cron expressions (`scheduleCron`), attaches optional repo `skillPath`, freeform `instructions`, and `fixedAllowedUrls`, and dispatches idempotently to one online worker carrying the matching repository.
- **Consecutive failure blocking:** Three identical consecutive failures block a job and light a `job-blocked:<slug>` Candle. Resolving that Candle (`answer`, `accept`, or `out`) as a human operator clears the job block and wakes the workspace Master Djinn immediately.
- **Approval expiry:** Pending approvals default to a 12-hour TTL (`DARIUS_WORKER_APPROVAL_TTL_MS`, 1 minute to 7 days) and auto-expire on both workers and Control Plane sweeps so Djinns never stay wedged in `waiting_human`.
- **Run Journal & pinned fast paths:** Runs record checkpoints and git-bundle blobs in Postgres (`run_journal`, `run_blobs`; encrypted with AAD when `VAULT_MASTER_KEY_HEX` is set) and support `/resume` and `/fork` with attempt fencing. Recurring jobs can also pin a read-only Bun fast-path script in Git that prints `{ "summary": string, "writes": [{ "path": string, "content": string }] }` and exits `75` to fall back to the LLM path.

## Experimental & contract-only components

To keep expectations honest, these pieces exist as contracts and tested modules in `src/v2/` but are **not yet wired into live production execution**:

- **`microvm` sandbox driver:** Contract and test seam exist (`src/v2/worker/microvm-driver.ts`); production workers use the `container` (`podman`) driver today.
- **Collie Wire v2 bridge:** Protocol contracts and bridge tests exist (`src/v2/collie/bridge.ts`), but no live entrypoint starts the bridge yet.
- **Causal taint runtime enforcement:** Opaque external handles (`$h:<id>`), the Quarantine Extractor, offline worktree thaw, and automated `run_start_sha` fork judging exist in `src/v2/control-plane/causal-kernel.ts` and tests, not yet wired into live worker loops.

## Generated references

For exact CLI flags, console slash commands, MCP tool schemas, environment variables, and DuckDB view columns, run `bun scripts/export_docs_ref.ts --out ./site-ref` or inspect the source contracts directly (`src/v2/contracts/`, `src/v2/mcp/catalog.ts`).

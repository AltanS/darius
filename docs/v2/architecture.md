# Architecture & Core Concepts

Darius v2 separates orchestration, memory, and secrets (the **Control Plane**) from untrusted code execution (Collie sandboxed runners or legacy **Machine Workers**).

## The six primitives

1. **Speakable Durable Djinns.** Each workspace has one persistent **Master Djinn** on the Control Plane backed by a minimal per-project Djinn harness (`src/v2/control-plane/djinn-harness.ts`, `<= 12` typed tools, zero shell/file/UI/sub-agent tools, trust-split 30-second wake coalescing, 3-tier rule -> triage -> plan ladder, and deterministic cassette replay). A thin human-only **Global Front Desk** (`src/v2/control-plane/front-desk.ts`) exposes typed numeric/enum fleet telemetry with zero direct dispatch Warrants and an irreversible server-side taint latch on untrusted cross-project text.
2. **Two Open Plugs & Ephemeral Sandboxes.** Darius Hub integrates with Collie via two narrow seams:
   - **Plug 1 (`darius acp --project <project_id>`):** Stateless ACP JSON-RPC 2.0 stdio adapter attached to Bay Postgres via verified `project_bindings`, streaming monotonic `event_seq` updates with idempotent `session/load(after_seq)` replay and disabling ephemeral `elicitation/create`.
   - **Plug 2 (Collie Wire v2 RPC):** Typed client (`src/v2/collie/schema-client.ts`) with separate scoped Warrants: `dispatch` for runner execution and Hub Tree screens (`tree/jobs`, `tree/tracker`, `tree/spend`), and narrow `post_candle` (`candle_push`) for Collie Hill asks.
   - Legacy `src/v2/worker/` OCI container execution (`podman` with `--network=none`, capability proxy, and `POST /v2/worker/llm-step`) remains intact behind per-job `executor = "worker" | "collie"` until live cutover parity completes.
3. **Candles & Approvals.** A **Candle** is a keyed problem requiring human judgment (`lit`, `answered`, `accepted`, `out`). Repeated alerts for the same key update one Candle instead of spamming duplicates. Collie Hill answers carry a paired-device Ed25519 signature over `(askId, answerJson, nonce)` verified against `paired_devices` with single-use `hill_nonces` replay rejection (`resolved_via = 'collie_hill'`). Hardened `runner_propose` asks require `wake_trust = 'human_verified'` and a `candidateId` present in host `runners.discover` with zero arbitrary `argv`, `env`, or `egress_allow`.
4. **4-Layer Memory Engine & Immutable Event Log.** Workspaces, `project_bindings`, Djinns, jobs, durable `orders`, approvals, Candles, encrypted keys, and tracker records live in PostgreSQL 17 (`sql/v2/001` through `011`).
   - **Pre-insert secret scrubber:** Redacts standard API keys, PEM blocks, high-entropy assignments, and exact/base64/hex/URL-encoded known vault secrets before any event, belief, or proposal write.
   - **3-level trust taint & bi-temporal beliefs:** Events carry non-malleable `origin_trust` (`human_verified`, `internal_tool`, `external_untrusted`) plus payload-free `event_lineage` and `wake_reads`. Event-sourced `beliefs` (`current_beliefs` view) promote only through human-gated `proposals`. Recursive causal quarantine traverses `parent_event_ids` and `wake_reads -> emitted_event_ids`, quarantines transitive descendants, and restores valid displaced beliefs.
   - **L3 Memory Card & hybrid DuckDB archive:** Deterministic `<200`-line Project Memory Card verifies `CLAUDE.md` against `claude_md_pins.approved_sha256` (demoting unpinned or modified files into quoted untrusted data). `createHybridMemoryBackend` unions hot Postgres (`seq > cold_max_seq`) with a locked-down DuckDB CLI reader (`seq <= cold_max_seq`, disabled extensions and `LocalFileSystem`, anti-joined against quarantined `event_id`s), paired with `darius memory purge` and durable Postgres `project_wake_leases`.
5. **Headless MCP Server & Break-Glass SSH Admin.** Local stdio (`darius mcp --remote-only`) and remote Streamable HTTP (`POST /v2/mcp`) expose the same `read` and `order` tool catalog, skills (`darius://skills/<slug>`), and events (SEP-3415) with zero Collie or UI dependency. For offline break-glass control on Bay, `darius admin` provides `answer-candle`, stdin-only `set-key`, `pause-all-jobs`, `resume-all-jobs`, `set-spend-cap`, and `reissue-warrant`.
6. **Central Tracker.** Milestones, specs, verification checklists, exclusive spec claims, and worklog threads live in Postgres and publish read-only progress to `tree/tracker`.

## Spend controls & model routing

- **Daily and monthly USD spend caps:** Both `POST /v2/worker/llm-step` and the Djinn harness enforce each workspace's `dailySpendCap` (default `$10/day`) and `monthlyBudgetUsd` (workspace override or encrypted key cap) fail-closed with HTTP `402` and a lit `spend-cap:daily` or `spend-cap:monthly` Candle.
- **Per-run guardrails:** Per-wake and per-run turn/USD limits bound every execution (`$0.50` default wake cap in the harness; `10` turns / `$2` for legacy Task Djinns).
- **Provider keys:** Keys live encrypted in Postgres `workspace_keys` (AES-256-GCM with `VAULT_MASTER_KEY_HEX`) and can be rotated via stdin-only `darius admin set-key`. v2 normalizes the Google provider ID to `gemini` (accepting `google` as an alias).
- **Model routing:** Workspaces route requests through logical tiers (`fast`, `balanced`, `deep`, `default`), pinned model IDs, or trusted operator overrides, and fail closed with a deduplicated `missing-key:<provider>` Candle if no key exists.

## Scheduling, 4-step dispatch ladder & cutover staging

- **Collie 4-step scheduled ladder (`executor = 'collie'`):** Evaluates 5-field UTC cron expressions via `project_bindings`: (1) net-none `bwrap-check` (`$0` LLM on exit 0), (2) pinned Git fast-path script (exit 75 falls through), (3) boxed catalog runner enforcing `needs_login` non-retry Candle, `on_offline` policy (`skip`, single-coalesced `queue`, or explicit `fallback:<runner>`), `human_held` non-failure skip, and fleet-wide `bucket_usage_log` `per_hour` caps, and (4) deduplicated Hill Candle + single-shot offline email hook after 3 identical failures or 2 missed offline periods.
- **3-step adoption ladder:** Start at Collie standalone, add scheduled net-none checks, then attach Darius Hub (see [Collie Hub Setup & `runners.toml`](collie-hub-setup.md) for copy-paste runner configs, proof commands, and offline break-glass step-down commands).
- **Safe cutover staging:** Legacy `src/v2/worker/`, `src/v2/web/`, `src/v2/console/`, and legacy v1 remain live behind `executor = "worker" | "collie"` and the parity table in [M118 Cutover Parity](m118-cutover-parity.md) until every active job proves 3 consecutive green Collie runs.

## Experimental & contract-only components

- **`microvm` sandbox driver:** Contract and test seam exist (`src/v2/worker/microvm-driver.ts`); Linux production runs use Collie `bwrap` profiles or legacy rootless `podman` containers.
- **Causal taint runtime enforcement for legacy workers:** Opaque external handles (`$h:<id>`), Quarantine Extractor, offline worktree thaw, and automated `run_start_sha` fork judging exist in `src/v2/control-plane/causal-kernel.ts` and tests.

## Generated references

For exact CLI flags, console slash commands, MCP tool schemas, environment variables, and DuckDB view columns, run `bun scripts/export_docs_ref.ts --out ./site-ref` or inspect the source contracts directly (`src/v2/contracts/`, `src/v2/mcp/catalog.ts`).
